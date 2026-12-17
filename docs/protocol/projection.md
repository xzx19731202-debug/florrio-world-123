# 当前构建的实体投影

本文适用于 2026-12-07 17:54:39（Asia/Shanghai）抓取的 build `52618caec8c835bda88ce34c17aa6214ef3f7f84`。官方发布日期未知；抓取时站点首页返回 Cloudflare 403 challenge，未证明该 build 仍在线。唯一版本参数源为 `protocol/builds/52618cae.json`，服务端通过语义 helper 编码，录像逐连接选择原 build。上一版文档保存在 `reference/52618cae/evidence/client-update/baseline-docs/`。

原世界消费者为 `f1568`，组件安装器为 `f2372`。[字段审计](../../reference/52618cae/evidence/entity/projection-fields.json)、[组件安装器](../../reference/52618cae/evidence/entity/component-inventory.json)记录原分支行号与归一化哈希。[字段字典](projection-fields.json)列出了本地支持的 51 项常规 sparse 字段。full 仅支持 minimal radius+transform。

## 世界帧边界

外层 codec 解开后，world_snapshot1 包含 `epoch、tick、请求ACK、blockBytes`（均为varuint），随后为：

```text
deletionCount:varuint
reserved:1 byte
deletedHandles:typed I[count]
reserved:1 byte
entityRecords
zeroHandle:typed I=0
```

以上均计入 `blockBytes`。本版 `snapshot_deletion_prefix_bytes=1`、`snapshot_entity_prefix_bytes=1`（上一版均为2），空块长度为 **7**。块外仍有 `snapshot_trailer_bytes=2`，再接 `tick+1` tag 与内嵌命令，raw0终止，最后为两个skip字节和一个varuint0。三个间隔不得合并或互换。

旧tick路径可依blockBytes跳过实体后继续消费命令。世界回执只证明原件读到帧头；实体状态、输入方向和画面另行验证。

## 实体头与 full

记录先写完整handle，再写header。原件将header **XOR203** 后解释：

| bit | 行为 |
| ---: | --- |
| 1 | full固定成员 |
| 128 | arriving原生到达动画 |
| 64 | 省略组件安装列表 |
| 16 | 组件列表为原始u32le mask |
| 2 | 扩展完整成员 |

普通 sparse header=203，full=202，full+arriving=74。非mask列表使用递增component ID的正差分XOR1，raw1结束。minimal full为组件 **4(radius)、7(transform)**，列表 `050201`，等效原始mask **72/0x48**。

```text
u8 radiusFlags, f32 radius, f32 x, f32 y, typed I parentHandle, u16 angle
```

**本版线序再次变化**：`8dc46ade` 为 radius、flags、x、parent、angle、y，本版为 flags、radius、x、y、parent、angle；坐标raw offset为X+12、Y+16（Y由上一版+40移位）。[轴向审计](../../reference/52618cae/evidence/entity/axis-audit.json)记录本版轴消费者与组件payload顺序。不能按旧线序或相同总长度推断语义。

`acceptedMasks=[72]`。不套用其他版本的compound full schema；初始实体以minimal full建立，再用已命名sparse补齐。角度仍按 `2π/65535` 转换；宿主API使用普通世界(x,y)。

## Sparse 字段

先写header203及空组件流raw1，再按递增field ID写正差分XOR1，raw1终止字段。遗漏成员保留原值。下表为上一版（8dc46ade）ID → 本版ID；类型 `B/H/I/f/d` 分别为u8/u16le/typed u32/f32le/f64le。

| 字段 | 上一版 ID → 本版ID | wire类型 | 组件 / 本版ID |
| --- | --- | --- | --- |
| health_flags | 3 → 3 | B | health / 1 |
| health | 4 → 1 | B | health / 1 |
| shield | 5 → 2 | B | health / 1 |
| gaze | 17 → 6 | B | player / 2 |
| flower_flags | 19 → 8 | varuint | player / 2 |
| talents | 26 → 12 | bytes14 | player / 2 |
| equipment | 28 → 14 | equipment | player / 2 |
| petal_flags | 7 → 17 | B | petal / 3 |
| petal_descriptor | 6 → 18 | descriptor | petal / 3 |
| radius | 1 → 20 | f | radius / 4 |
| slot_counter | 12 → 21 | varuint | recharge / 5 |
| slot_recharge | 11 → 22 | varuint | recharge / 5 |
| slot_health | 8 → 23 | B | recharge / 5 |
| slot_index | 10 → 24 | B | recharge / 5 |
| slot_flags | 13 → 25 | B | recharge / 5 |
| slot_petals | 9 → 26 | indexed_handles8 | recharge / 5 |
| render_layer | 14 → 27 | B | style / 6 |
| render_flags | 15 → 28 | B | style / 6 |
| position_x | 29 → 29 | f | transform / 7 |
| position_y | 32 → 30 | f | transform / 7 |
| angle | 31 → 32 | H | transform / 7 |
| loot_flags | 91 → 33 | B | loot / 8 |
| loot_descriptor | 90 → 34 | loot_descriptor | loot / 8 |
| loot_count | 89 → 35 | varuint | loot / 8 |
| web_flags | 100 → 60 | B | web / 16 |
| map_resource | 92 → 40 | pair | region / 11 |
| view_follow | 56 → 44 | I | view / 13 |
| death_source | 62 → 45 | death_source | view / 13 |
| camera_x | 55 → 47 | f | view / 13 |
| camera_y | 63 → 50 | f | view / 13 |
| view_zoom | 57 → 51 | f | view / 13 |
| view_flags | 60 → 52 | B | view / 13 |
| effect_flags | 79 → 53 | H | effects / 14 |
| petal_reload_multiplier | — → 55 | f | effects / 14 |
| status_labels | 81 → 56 | status_labels | effects / 14 |
| petal_health_bonus | — → 57 | f | effects / 14 |
| name_metadata | 51 → 59 | string | name / 15 |
| name | 52 → 58 | string | name / 15 |
| mob_state | 44 → 38 | B | mob_state / 10 |
| mob_descriptor | 68 → 61 | descriptor | mob / 17 |
| mob_flags | 69 → 62 | B | mob / 17 |
| portal_color | 45 → 70 | rgb | portal / 20 |
| projectile_type | 70 → 88 | varuint | projectile / 24 |
| projectile_flags | 71 → 89 | B | projectile / 24 |
| monotonic_milliseconds | 46 → 94 | d | clock / 9 |
| unix_seconds | 48 → 92 | d | clock / 9 |
| attached_source | 101 → 100 | I | attachment / 27 |
| petal_owner | 102 → 101 | I | attachment / 27 |
| segment_leader | 65 → 102 | I | segment / 28 |

`descriptor` 为type varuint及非零type的rarity u8；`projectile_type` 是varuint，尽管原件缩窄存成u8。复杂payload边界见[字段字典](projection-fields.json)与原始执行样本。

health1/shield2、slot_health23/slot_index24、render_layer27/render_flags28按独立消费者区分。HUD主名name58写component+12；metadata59写+24；两者已按本版原生消费者校正。mob_state38与web_flags60属于不同组件；attached_source100和petal_owner101也不可互换。原件 `f2372` 安装组件 27 时设置 `entity+60` 的 `0x04` 标志，并初始化 `entity+140` 与 `entity+152` 的引用节点。各项审计与执行范围见字段字典和迁移报告。

## 坐标、相机与时钟

transform **X29/raw+12，Y30/raw+16**；sparse线序为X、Y、angle32。parent解析后的实体指针位于transform+20，+24为关联列表节点。

相机 **X47/view+56，Y50/view+136**，独立于transform raw槽位。view_follow44不会自动补齐相机中心；spawn、移动、代际复用与恢复均需同步相机。camera_delta(view,x,y)在线路上先X后Y，tag为 `2e 02 01`。zoom51与flags52独立；开始页flags4/follow0，Ready后flags0/follow player。

两个时钟均为f64：field92写renderer owner+536，field94写owner+560。field92的Unix秒与43200秒周期由原消费者确认；field94经相同ECS+1388 owner进入原Target Dummy计时缓存，累计伤害除以 `(current-start)/1000` 得到DPS。毫秒绝对起点及动画时钟转移不在本次证明范围。

应用层typed `I` 继续对逻辑值ROTL17后写little-endian，原件读后ROTR17，覆盖完整handle、删除列表、parent与sparse引用。原始component mask、物理压缩长度、varuint和浮点数不旋转。逻辑handle低15位为slot，高位为generation；删除需匹配完整generation。

region11的map_resource40提供kind及seed，player.parent指向region，view.follow指向player。29张地图与上一版逐字节相同，当前来源为 `reference/52618cae/embedded/maps/`。

## 验证边界

本版的字段、组件与执行证据在 `reference/52618cae/evidence/entity/`；codec 500例、C++单元/原生测试与浏览器回归结果见[迁移报告](../../reports/client-update-52618cae.md)。原函数值验证不代替画面验收。历史build规格、录像和报告保持原身份。
