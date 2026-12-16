#include "world/world_instance.hpp"

#include "world/petals/action.hpp"
#include "world/combat_math.hpp"

#include <algorithm>
#include <cmath>

namespace florr::world {

bool WorldInstance::petal_enabled(const PetalSlot& slot) const {
  if (slot.kind == Petal::none || slot.kind == Petal::mimic) {
    return false;
  }
  if (!psionic_slots_.empty()) {
    const auto blocked = psionic_slots_.find(slot.owner_life);
    if (blocked != psionic_slots_.end() && blocked->second.index == slot.loadout_slot) {
      return false;
    }
  }
  if (petal_definition(slot.kind).stackable) {
    return true;
  }
  for (const auto& other : petal_slots_) {
    if (other.owner_life != slot.owner_life || other.kind != slot.kind || &other == &slot) {
      continue;
    }
    if (other.rarity > slot.rarity ||
        (other.rarity == slot.rarity &&
         ((!other.mimic && slot.mimic) ||
          (other.mimic == slot.mimic &&
           (other.loadout_slot < slot.loadout_slot ||
            (other.loadout_slot == slot.loadout_slot && &other < &slot)))))) {
      return false;
    }
  }
  return true;
}

bool WorldInstance::petals_disabled(core::LifeId life, Petal kind) const {
  const auto* owner = players_.find_life(life);
  const auto* body = owner ? store_.find(owner->body) : nullptr;
  const auto* value = owner ? profile(owner->body) : nullptr;
  return !owner || owner->phase != sim::PlayerPhase::alive || !body || !value ||
         (value->status.burrow_until > elapsed_ &&
          (kind == Petal::none || !petal_definition(kind).passive)) ||
         map_->petals_disabled(body->position);
}

double WorldInstance::petal_rotation_speed(core::LifeId life) const {
  const auto* player = players_.find_life(life);
  if (!player || petals_disabled(life)) {
    return 0;
  }
  const auto yin_yangs =
      std::count_if(petal_slots_.begin(), petal_slots_.end(), [&](const auto& slot) {
        return slot.owner_life == life && slot.kind == Petal::yin_yang && slot.copy_index == 0 &&
               petal_enabled(slot);
      });
  const double direction = yin_yangs % 2 == 0 ? 1.0 : -1.0;
  return (combat_rules_.orbit_speed + talent_stats(player->account).rotation - 2.5 +
          player_stats(life).orbit_speed_multiplier - 1) *
         player->orbit_speed_control * direction;
}

void WorldInstance::disable_slot(PetalSlot& slot) {
  if (slot.disabled) {
    return;
  }
  slot.disabled = true;
  // Disabling is not a petal death: Egg summons and break explosions must
  // not trigger when entering a shortcut or suppressing a redundant copy.
  remove_petal_summons(slot);
  erase_entity(slot.entity);
  slot.entity = {};
  slot.active_seconds = 0;
  slot.attack_timer = 0;
  slot.ability_timer = 0;
  if (slot.kind == Petal::root) {
    slot.charges = 0;
  }
  slot.start_reload(slot.reload_seconds * stats(slot.owner_life).reload_multiplier);
  slot.healing_ready = false;
}

void WorldInstance::PetalSlot::advance_reload(double dt, double multiplier) {
  const double primary = reload_seconds * multiplier;
  if (reload_kind == Reload::pending_swap) {
    // Stats now include every newly equipped Golden Leaf. A changing Mimic
    // may also have part of a previous swap left to finish.
    reload_duration = std::max(reload_duration, primary);
    reload_remaining = std::max(reload_remaining, primary);
    reload_kind = Reload::swap;
  } else if (reload_remaining > 0) {
    // Changing the loadout changes the rate, preserving the progress shown
    // by the client. The minimum swap delay is independent of primary reload.
    const double duration = std::max(reload_floor, primary);
    if (duration != reload_duration) {
      reload_remaining *= duration / reload_duration;
      reload_duration = duration;
    }
  }
  reload_remaining = std::max(0.0, reload_remaining - dt);
}

void WorldInstance::prepare_petals(PetalPass& pass, double dt) {
  std::map<core::LifeId, double> orbit_speeds;
  std::map<core::LifeId, double> cog_advances;
  for (const auto& [account, player] : players_.records()) {
    (void)account;
    orbit_speeds[player.life] = petal_rotation_speed(player.life);
  }
  // Mob positions do not advance until after this ability pass. Index them
  // once so ordinary petal attraction never scans all world entities per petal.
  if (!petal_slots_.empty()) {
    snapshot_grid_.clear();
    for (const auto& [id, candidate] : profiles_) {
      if (!can_attract_petals(candidate)) {
        continue;
      }
      if (mob_underground(id)) {
        continue;
      }
      if (const auto* body = store_.find(id); body && body->alive) {
        snapshot_grid_.insert(id.slot, core::aabb_around(body->position, candidate.radius));
      }
    }
  }
  for (auto& slot : petal_slots_) {
    if (!petal_enabled(slot) || petals_disabled(slot.owner_life, slot.kind)) {
      continue;
    }
    if (slot.kind == Petal::cog && cog_advances.count(slot.owner_life) == 0) {
      const auto* player = players_.find_life(slot.owner_life);
      if (player) {
        const double speed = std::abs(orbit_speeds.at(slot.owner_life));
        // Cog changes the shared orbit into one-radian steps. Keep the
        // fractional progress on one equipped Cog so every slot steps together.
        const double before = std::floor(slot.ability_timer);
        slot.ability_timer += dt * speed;
        cog_advances[slot.owner_life] = std::floor(slot.ability_timer) - before;
      }
    }
    if (slot.kind != Petal::moon) {
      continue;
    }
    const auto* moon = store_.find(slot.entity);
    if (moon != nullptr) {
      pass.orbit_centers[slot.owner_life] = moon->position;
    }
  }

  pass.active_petals.reserve(petal_slots_.size());
  // Finish shell breaks and reloads before deriving the shared orbit layout.
  for (auto& slot : petal_slots_) {
    if (slot.kind == Petal::none) {
      continue;
    }
    const auto* player = players_.find_life(slot.owner_life);
    auto* owner = player ? store_.find(player->body) : nullptr;
    if (!player || !owner || player->phase != sim::PlayerPhase::alive) {
      continue;
    }
    if (!petal_enabled(slot) || petals_disabled(slot.owner_life, slot.kind)) {
      disable_slot(slot);
      continue;
    }
    if (slot.disabled) {
      // A re-enabled petal starts its complete recharge now. Time spent
      // disabled cannot finish either an existing reload or an ability delay.
      slot.disabled = false;
      slot.start_reload(slot.reload_seconds * stats(slot.owner_life).reload_multiplier);
      continue;
    }
    const auto& behavior_value = petal_behavior(slot.kind);
    if (slot.behavior == nullptr && behavior_value.defined) {
      slot.behavior = &behavior_value;
    }
    const auto* owner_profile = profile(player->body);
    if (!owner_profile) {
      continue;
    }
    const auto& life_stats = stats(player->life);
    // After first becoming ready, these petals heal even during ordinary
    // breakage/recharge. Forced recharge must finish before healing resumes.
    const bool equipped_healing =
        slot.kind == Petal::leaf ||
        (slot.kind == Petal::yucca && player->defend && !player->attack) ||
        (slot.kind == Petal::starfish && owner_profile->health < owner_profile->max_health * 0.75);
    if (equipped_healing && slot.healing_ready && slot.copy_index == 0 &&
        owner_profile->status.burrow_until <= elapsed_ &&
        petal_healing_capacity(*owner_profile, life_stats, elapsed_) > 0) {
      const auto* rules = definition_for_rarity(slot.kind, slot.rarity);
      if (rules) {
        const auto healing = rules->attributes.find("heal_per_second");
        if (healing != rules->attributes.end()) {
          pending_health_.push_back({player->body, slot.entity, player->account, slot.owner_life,
                                     healing->second * dt * life_stats.heal_multiplier,
                                     DamageKind::true_damage, "petal-heal-aura"});
        }
      }
    }

    const double orbit_speed = orbit_speeds.at(slot.owner_life);
    const bool wearable = petal_definition(slot.kind).passive;
    if (!wearable) {
      const double advance = cog_advances.count(slot.owner_life) > 0
                                 ? std::copysign(cog_advances[slot.owner_life], orbit_speed)
                                 : dt * orbit_speed;
      slot.phase = std::fmod(slot.phase + advance, tau);
    }
    slot.active_seconds += dt;

    auto* body = store_.find(slot.entity);
    if (const auto* current = profile(slot.entity); body && current && current->health <= 0) {
      // Depleted petals must reload before any activation can use them again.
      break_petal(slot.entity, "health-depleted");
      continue;
    }
    if (!body) {
      if (behavior_value.ability == PetalAbility::summon &&
          behavior_value.activation == PetalActivation::on_break && !slot.summons.empty()) {
        continue;
      }
      // A placed (ground) petal keeps the slot occupied without recharging.
      if (slot.placed.valid() && store_.find(slot.placed)) {
        continue;
      }
      slot.placed = {};
      slot.advance_reload(dt, life_stats.reload_multiplier);
      if (slot.reload_remaining > 1e-9) {
        continue;
      }
      if (slot.kind == Petal::card) {
        // Card becomes a random petal of its own rarity each cycle.
        std::vector<const PetalDefinition*> pool;
        for (const auto& candidate : catalog_->petals()) {
          if (candidate.kind == Petal::card || candidate.kind == Petal::mimic ||
              candidate.kind == Petal::corruption || candidate.kind == Petal::none) {
            continue;
          }
          if (!candidate.rarities[slot.rarity]) {
            continue;
          }
          pool.push_back(&candidate);
        }
        if (!pool.empty()) {
          const auto index = static_cast<std::size_t>(rng_.unit(core::RngStream::effects) *
                                                      static_cast<double>(pool.size()));
          const auto& chosen = *pool[std::min(index, pool.size() - 1)];
          const auto& rules = *chosen.rarities[slot.rarity];
          slot.kind = chosen.kind;
          slot.name = chosen.name;
          slot.effect = chosen.effect;
          slot.behavior = &petal_behavior(chosen.kind);
          slot.radius = chosen.simulation_radius;
          slot.health = rules.health.value_or(1.0);
          slot.damage = rules.damage.value_or(0.0);
          slot.heal = rules.heal.value_or(0.0);
          slot.activation_seconds = rules.activation_seconds.value_or(0.0);
          slot.reload_seconds = rules.reload_seconds.value_or(0.0);
          record("card-transform", slot.entity, slot.owner_life, owner->position, 0,
                 std::string(petal_sid(chosen.kind)));
        }
      }
      const auto entity = materialize_petal(slot);
      if (entity.valid()) {
        record("petal-recharged", entity, slot.owner_life, owner->position, 0, "reload");
      }
      body = store_.find(slot.entity);
      if (!body) {
        continue;
      }
    }
    auto* value = profile(slot.entity);
    if (!value) {
      continue;
    }
    if (value->web_flight) {
      continue;  // The slot reloads only when this same petal lands or breaks.
    }
    pass.active_petals.emplace_back(&slot, &behavior_value);
  }

  for (const auto& [account, player] : players_.records()) {
    (void)account;
    if (player.phase == sim::PlayerPhase::alive) {
      space_equipped_petals(player.life, 0, true);
    }
  }
}

}  // namespace florr::world
