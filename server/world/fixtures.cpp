#include "world/world_instance.hpp"

#include "world/combat_math.hpp"
#include "world/rarity_radius.hpp"

#include <algorithm>
#include <cmath>
#include <stdexcept>

namespace florr::world {

void WorldInstance::ensure_dev_fixture(core::Vec2 spawn) {
  if (fixture_spawned_) {
    return;
  }
  fixture_spawned_ = true;
  spawn_mob(Mob::rock, spawn + core::Vec2{320, 0}, mob_radius, 75);
  const auto ladybug = spawn_mob(Mob::ladybug, spawn + core::Vec2{-260, 260}, mob_radius, 60);
  const auto ant = spawn_mob(Mob::ant_baby, spawn + core::Vec2{0, -320}, 24, 25);
  // G2 retains its static display fixture. The arena and death fixtures
  // separately exercise active pursuit.
  profiles_.at(ladybug).speed = 0;
  profiles_.at(ant).speed = 0;
  const auto missile =
      spawn_entity(EntityKind::projectile, "Missile", spawn + core::Vec2{120, 120}, 10, 2);
  profiles_.at(missile).petal = Petal::missile;
  spawn_drop(Petal::light, Rarity::unusual, spawn + core::Vec2{0, 180});
}

void WorldInstance::apply_fixture(std::string_view name) {
  if (name == "et-density" && map_->map_id() == "sewers") {
    // Exercise the live Ultra region. Keep its natural spawns, loot and
    // running combat instead of replacing them with the desert fixture.
    for (const auto& [account, player] : players_.records()) {
      (void)account;
      auto* body = store_.find(player.body);
      auto* value = profile(player.body);
      if (!body || !value || player.phase != sim::PlayerPhase::alive) continue;
      for (int i = 0; i < 450; ++i) {
        const core::Vec2 point{41500.0 + (i % 19) * 85.0, 6800.0 + (i / 19) * 80.0};
        if (map_->blocked(point, 120)) continue;
        body->position = point;
        value->status.shield = value->status.shield_max = 1.0e10;
        value->knockback = {};
        break;
      }
    }
    return;
  }
  const auto populate_et = [this](core::Vec2 spawn, unsigned limit, bool refill) {
    // Populate a 19200 x 9800 ET viewport. Run normal movement, animation
    // and combat at catalog radii. Walls and the camera determine how many
    // of these mobs are actually visible during a measurement.
    constexpr Mob kinds[]{Mob::beetle, Mob::ladybug, Mob::ant_worker, Mob::bee,
                          Mob::ant_soldier, Mob::spider, Mob::scorpion, Mob::ant_baby};
    unsigned count = 0;
    // A coprime stride visits every candidate once, across the viewport.
    for (int i = 0; i < 17 * 33 && count < limit; ++i) {
      const int cell = i * 137 % (17 * 33);
      const int row = cell / 33 - 8;
      const int col = cell % 33 - 16;
      if (std::abs(col) <= 2 && std::abs(row) <= 2) continue;
      const auto point = spawn + core::Vec2{col * 545.0 + (row % 2) * 120.0, row * 525.0};
      const Mob kind = kinds[static_cast<unsigned>(row * 11 + col + 128) % std::size(kinds)];
      const auto tier = count % 9 == 0 && mob_definition(kind).rarities[Rarity::super]
                            ? Rarity::super
                            : Rarity::ultra;
      if (!mob_definition(kind).rarities[tier]) continue;
      const double radius = sample_mob_radius(kind, tier);
      if (map_->blocked(point, radius) || (refill && !position_available(point, radius))) {
        continue;
      }
      spawn_mob_with_radius(kind, tier, point, radius);
      ++count;
    }
  };
  if (name == "et-refill") {
    // During a long run, add a small wave without resetting live entities,
    // equipment, damage, drops or camera state. Bound repeated requests.
    if (!catalog_ || !fixture_spawned_) return;
    unsigned mobs = 0;
    for (const auto& [id, value] : profiles_) {
      (void)id;
      if (value.kind == EntityKind::mob) ++mobs;
    }
    if (mobs >= 320) return;
    for (const auto& [account, player] : players_.records()) {
      (void)account;
      const auto* body = store_.find(player.body);
      if (body && player.phase == sim::PlayerPhase::alive) {
        populate_et(body->position, std::min(36u, 320u - mobs), true);
        break;
      }
    }
    return;
  }
  if (name == "default") {
    ensure_dev_fixture(map_->spawn_point());
    return;
  }
  fixture_spawned_ = true;
  std::vector<core::EntityId> removed;
  for (const auto& [entity, value] : profiles_) {
    if (value.kind != EntityKind::player) {
      removed.push_back(entity);
    }
  }
  for (const auto entity : removed) {
    erase_entity(entity);
  }
  petal_slots_.clear();
  contributions_.clear();
  last_damage_.clear();
  const auto fixture_point = [this, name](core::Vec2 origin) {
    const auto clear = [this, name](core::Vec2 point) {
      const auto target_offset = name == "orbit" || name == "target-dummy" ? 120.0 : 150.0;
      return !map_->blocked(point, player_radius) &&
             ((name != "target" && name != "orbit" && name != "target-dummy") ||
              !map_->blocked(point + core::Vec2{target_offset, 0}, 30)) &&
             std::none_of(map_->warps().begin(), map_->warps().end(), [&](const auto& warp) {
               return warp.kind == "warp" && !warp.map.empty() && warp.contains(point);
             });
    };
    if (clear(origin)) {
      return origin;
    }
    // Sewers and Factory spawn inside their return portals. A dev scene keeps
    // the current life, so move it clear of triggers with room for its target.
    for (unsigned ring = 1; ring <= 32; ++ring) {
      for (unsigned angle = 0; angle < 32; ++angle) {
        const auto point =
            origin +
            core::Vec2{std::cos(tau * angle / 32), std::sin(tau * angle / 32)} * (ring * 64.0);
        if (clear(point)) {
          return point;
        }
      }
    }
    throw std::runtime_error("No clear developer fixture position");
  };
  auto spawn = fixture_point(map_->spawn_point());
  if (name == "et-density") {
    // Use the checkpoint selected by the browser benchmark, not the
    // starting area. Keep the same camera, loadout and map tiles.
    for (const auto& [account, player] : players_.records()) {
      (void)account;
      const auto* body = store_.find(player.body);
      if (body && player.phase == sim::PlayerPhase::alive) {
        spawn = fixture_point(body->position);
        break;
      }
    }
  }
  const bool dandelion = name == "recorded-dandelion" || name == "recorded-dandelion-death";
  unsigned player_index{};
  for (const auto& [account, player] : players_.records()) {
    (void)account;
    auto* body = store_.find(player.body);
    if (!body || player.phase != sim::PlayerPhase::alive) {
      continue;
    }
    const auto offset = static_cast<double>(player_index++) * 64;
    const auto preferred = name == "wall" && map_->map_id() == "garden"
                               ? core::Vec2{20736, 22360}
                               : spawn + core::Vec2{offset, 0};
    body->position = fixture_point(preferred);
    auto* value = profile(player.body);
    value->health = value->max_health;
    value->knockback = {};
    if (name != "death" && name != "wall" && name != "recorded-native" &&
        name != "recorded-ocean-jungle" && !dandelion && name != "recorded-poison-contact" &&
        name != "recorded-worm") {
      equip_initial_petals(player.life);
    }
  }
  const auto prepare_contact_players = [&] {
    for (const auto& [account, player] : players_.records()) {
      (void)account;
      if (player.phase != sim::PlayerPhase::alive) {
        continue;
      }
      auto& flower = profiles_.at(player.body);
      flower.health = flower.max_health = 10000;
      if (dandelion) {
        spawn_petal_from_catalog(player.life, Petal::basic, Rarity::common,
                                 store_.find(player.body)->position, 58, 0);
      }
    }
  };
  if (name == "et-density" && catalog_) {
    // Keep the benchmark in live combat for the whole run, even under
    // sustained contact. Damage and hit effects still run normally.
    for (const auto& [account, player] : players_.records()) {
      (void)account;
      if (auto* flower = profile(player.body); flower && player.phase == sim::PlayerPhase::alive) {
        flower->status.shield = flower->status.shield_max = 1.0e10;
      }
    }
    populate_et(spawn, 160, false);
  } else if (name == "arena") {
    spawn_mob(Mob::rock, spawn + core::Vec2{160, 0}, 30, 60);
    spawn_mob(Mob::ladybug, spawn + core::Vec2{420, 140}, 30, 60);
  } else if (name == "flower-mobs") {
    // Exercise the original mob renderers that also consume flower state.
    const Mob kinds[]{Mob::mecha_flower, Mob::gambler, Mob::titan, Mob::ghost};
    for (std::size_t index = 0; index < std::size(kinds); ++index) {
      const core::Vec2 offset{index < 2 ? -160.0 : 160.0, index % 2 ? 160.0 : -160.0};
      const auto target = spawn_mob(kinds[index], spawn + offset, 30, 10000);
      profiles_.at(target).damage = 0;
      profiles_.at(target).speed = 0;
    }
  } else if (name == "recorded-sewers-battery") {
    // Keep the equipped loadout and exercise real body-contact discharges in
    // the original client. Guaranteed physical evasion must not absorb lightning.
    const auto fly = spawn_mob_from_catalog(Mob::fly, Rarity::common, spawn + core::Vec2{150, 0});
    auto& source = profiles_.at(fly);
    source.health = source.max_health = 100000;
    source.damage = 1;
    source.evasion = 1;
    source.status.shock_until = elapsed_ + 3600;
    prepare_contact_players();
  } else if (name == "bandage-undead") {
    for (const auto& [account, player] : players_.records()) {
      (void)account;
      const auto* body = store_.find(player.body);
      auto* flower = profile(player.body);
      if (!body || !flower || player.phase != sim::PlayerPhase::alive) {
        continue;
      }
      flower->status.invulnerable_until = 0;
      const auto damage = flower->max_health * 2;
      const auto incoming =
          spawn_entity(EntityKind::projectile, "incoming", body->position, 1, 100);
      auto& hit = profiles_.at(incoming);
      hit.petal = Petal::missile;
      hit.hostile = true;
      hit.damage = damage;
      hit.lifetime = 1;
    }
  } else if (name == "lightning-contact") {
    for (unsigned index = 0; index < 3; ++index) {
      const auto target =
          spawn_mob(Mob::rock, spawn + core::Vec2{120.0 + index * 180, 0}, 25, 10000);
      auto& value = profiles_.at(target);
      value.damage = 0;
      value.armor = 0;
    }
  } else if (dandelion) {
    const auto plant =
        spawn_mob_from_catalog(Mob::dandelion, Rarity::rare, spawn + core::Vec2{220, 0});
    profiles_.at(plant).health = profiles_.at(plant).max_health =
        name == "recorded-dandelion-death" ? 1 : 1000;
    profiles_.at(plant).damage = 0;
    prepare_contact_players();
  } else if (name == "disabled-bandage") {
    for (const auto& [account, player] : players_.records()) {
      if (const auto locked = locked_bandage_slot(account)) {
        psionic_slots_[player.life] = DisabledSlot{*locked, elapsed_ + 3};
      }
    }
  } else if (name == "disabled-petals") {
    for (const auto& [account, player] : players_.records()) {
      (void)account;
      if (player.phase == sim::PlayerPhase::alive) {
        profiles_.at(player.body).status.burrow_until = elapsed_ + 3;
      }
    }
  } else if (name == "recorded-worm") {
    const auto worm = spawn_mob_from_catalog(Mob::worm, Rarity::rare, spawn + core::Vec2{220, 0});
    profiles_.at(worm).damage = 0;
    prepare_contact_players();
  } else if (name == "recorded-poison-contact") {
    // The fixture supplies a real Spider and the original player input makes
    // contact; combat applies poison and its native tint through normal status.
    const auto spider =
        spawn_mob_from_catalog(Mob::spider, Rarity::common, spawn + core::Vec2{150, 0});
    auto& source = profiles_.at(spider);
    source.damage = 1;
    source.status.shock_until = elapsed_ + 30;
    prepare_contact_players();
  } else if (name == "termite-mound") {
    spawn_mob_from_catalog(Mob::termite_mound, Rarity::legendary, spawn);
  } else if (name == "recorded-ocean-jungle") {
    const Mob kinds[]{Mob::mantis, Mob::wasp, Mob::shell};
    const Petal visuals[]{Petal::peas, Petal::missile, Petal::pearl};
    const std::uint8_t native_types[]{6, 7, 8};
    const double radii[]{10.5, 16.5, 16.5};
    for (std::size_t index = 0; index < std::size(kinds); ++index) {
      const auto source = spawn_mob_from_catalog(kinds[index], Rarity::rare,
                                                 spawn + core::Vec2{-220.0 + 220.0 * index, -170});
      profiles_.at(source).damage = 0;
      profiles_.at(source).status.shock_until = elapsed_ + 60;
      const auto effect = spawn_effect_petal(
          visuals[index], Rarity::rare, "Recorded Ocean/Jungle projectile",
          spawn + core::Vec2{-220.0 + 220.0 * index, 100}, radii[index], {}, 60, {}, {});
      auto& value = profiles_.at(effect);
      value.native_projectile_type = native_types[index];
      value.projectile_source = source;
      value.hostile = false;
      // Wasp's normal initializer supplies its fourth, mounted native type7.
    }
    const auto head =
        spawn_mob_from_catalog(Mob::leech, Rarity::common, spawn + core::Vec2{120, 230});
    for (auto& [entity, value] : profiles_) {
      if (entity != head && value.health_owner != head) {
        continue;
      }
      value.damage = 0;
      value.status.shock_until = elapsed_ + 60;
    }
  } else if (name == "recorded-native") {
    // A development scene for the frozen client's recorded native effects.
    // Combat emits the Lightning coordinates and Shell grants its real shield.
    const Mob kinds[]{Mob::dandelion, Mob::hornet, Mob::bumble_bee, Mob::spider};
    const core::Vec2 offsets[]{{-180, -110}, {0, -170}, {180, -110}, {210, 130}};
    core::EntityId sources[4];
    for (std::size_t index = 0; index < std::size(kinds); ++index) {
      sources[index] = spawn_mob_from_catalog(kinds[index], Rarity::rare, spawn + offsets[index]);
      auto& source = profiles_.at(sources[index]);
      source.damage = 0;
      source.status.shock_until = elapsed_ + 30;
    }
    const Petal visuals[]{Petal::dandelion, Petal::missile, Petal::pollen};
    const std::uint8_t native_types[]{1, 2, 5};
    const double radii[]{16.2, 16.5, 10.5};
    for (std::size_t index = 0; index < std::size(visuals); ++index) {
      const auto effect = spawn_effect_petal(visuals[index], Rarity::rare, "Recorded native visual",
                                             spawn + core::Vec2{-180.0 + 120.0 * index, 110},
                                             radii[index], {}, 30, {}, {});
      auto& value = profiles_.at(effect);
      value.native_projectile_type = native_types[index];
      value.projectile_source = sources[index];
      value.hostile = false;  // Stationary display fixture; retain the native source link.
    }
    const auto web =
        spawn_ground_petal(Petal::web, Rarity::rare, spawn + core::Vec2{210, 40}, 17.85, 30, 0);
    profiles_.at(web).native_web = true;
    profiles_.at(web).projectile_source = sources[3];
    for (const auto& [account, player] : players_.records()) {
      if (player.phase != sim::PlayerPhase::alive) {
        continue;
      }
      const auto position = store_.find(player.body)->position;
      spawn_ground_petal(Petal::electric_web, Rarity::rare, spawn + core::Vec2{-210, 40}, 70, 30, 0,
                         player.life);
      spawn_petal_from_catalog(player.life, Petal::shell, Rarity::rare, position, 58, 0);
      petal_slots_.back().active_seconds = petal_slots_.back().activation_seconds;
      const auto origin = spawn + core::Vec2{-210, -80};
      const auto lightning = spawn_effect_petal(Petal::lightning, Rarity::rare, "Lightning source",
                                                origin, 5, {}, 1, player.life, account);
      spawn_lightning(lightning, account, player.life, origin, 1, 3, 230, 0.4);
      erase_entity(lightning);
      break;
    }
  } else if (name == "target") {
    const auto target = spawn_mob(Mob::rock, spawn + core::Vec2{150, 0}, 30, 20);
    profiles_.at(target).damage = 10;
  } else if (name == "target-dummy") {
    const auto target = spawn_mob(Mob::rock, spawn + core::Vec2{120, 0}, 25, 1e9);
    auto& dummy = profiles_.at(target);
    dummy.map_object = MapObjectKind::target_dummy;
    dummy.damage = map_object_definition(dummy.map_object).damage;
    dummy.armor = 0;
  } else if (name == "orbit") {
    // A durable target inside the expanded attack orbit but outside body
    // contact, so a test can observe petal narrow-phase contact repeatedly
    // without a Missile killing the target first. Development-only.
    const auto target = spawn_mob(Mob::rock, spawn + core::Vec2{120, 0}, 30, 500);
    profiles_.at(target).damage = 0;
  } else if (name == "death" || name == "wall") {
    for (const auto& [account, player] : players_.records()) {
      (void)account;
      const auto* body = store_.find(player.body);
      if (body && player.phase == sim::PlayerPhase::alive) {
        const auto target = spawn_mob(
            Mob::rock, body->position + (name == "wall" ? core::Vec2{0, 45} : core::Vec2{45, 0}),
            35, 10000);
        profiles_.at(target).damage = name == "death" ? 200 : 10;
      }
    }
  } else if (name == "drop") {
    const auto reachable = map_->resolve_move(spawn, {300, 0}, player_radius);
    spawn_drop(Petal::basic, Rarity::unusual, reachable);
  }
  record("fixture", {}, {}, spawn, 0, std::string(name));
}

}  // namespace florr::world
