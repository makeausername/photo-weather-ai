# 机位归属、气象预警和预报验证

## 生产更新

在项目目录执行 `DEPLOY_BRANCH=main bash scripts/update.sh`。脚本会备份数据库、应用迁移 0021、重建容器。保留现有地图密钥和地形数据。区划文件随镜像分发。不要手动重建 DEM。

后台「天气数据 → 预报验证」需要 providers.manage 权限。默认为日常真实预报留样。同一点再次查询并取得合格实况时自动配对，不额外发出气象请求。首次更新没有历史对照。若流量少或仅查询一次，可能长期没有已配对记录。

可选的固定样点会增加气象接口用量。确认额度后，在服务器 .env.production 里设置 WEATHER_VERIFY_STATIONS=1 至 8 并运行更新脚本。0 或未设置时关闭。按顺序选取上海陆家嘴、新疆赛里木湖、重庆江畔、河南老君山、拉萨、哈尔滨、海口、北京的固定坐标。单 API 实例按北京时间 02、08、14、20 时的第 8 至 13 分钟尝试各点一次，停机不补跑。每点每天通常 4 组预报，每组可包含多个提供方、多个接口，重启或多实例可能增加次数。固定样点验证基础气象预报，不包含用户自定义海拔或地形校正，查看「采样方式」可区分。

## 口径和限制

- 日常查询记录服务器生成的逐小时展示值。对相同 WGS84 坐标（保留六位小数）、预报时刻、采样方式与提前量分组，只保存首份预报。过滤历史、提前不足一小时、超过 72 小时或必需字段缺失的预报。提前量为 [1,6]、(6,24]、(24,72] 小时。
- 仅用同一请求坐标返回的[和风城市实况](https://dev.qweather.com/docs/api/weather/weather-now-webapi-v7/)原始记录。要求有观测时标、采集时不超过一小时、距预报整点不超过 10 分钟。取离整点最近的一条。无实况不计误差。城市实况可能与山顶、谷底的实际天气不同，不能代替现场观测。模型回填值、预报首小时和地形修正的实况不作真值。
- 气温、风速、总云量显示平均绝对误差。降水仅比对同一时标的降水信号（≥0.1 mm），不推断完全一致的累积时段。命中率为命中数除以命中与漏报之和，空报与正确无雨另列。未提供降水值的样本不计降水指标。阵风、云海和霞光暂缺可靠实测标签。
- 统计按预报有效时刻近 90 天及待验证预报汇总。季节按北京时间的月份划分，冬季为 12 月至次年 2 月。组别之间的预报时效、样本来源和地形分布可能不同。不同提前量可能共用同一条实况。日常查询有选择偏差，样本量不能代表独立站点数或全国准确率。
- 使用带服务端密钥的坐标摘要匹配。更换 JWT_SECRET 后新旧摘要不再配对。预报验证表不保存用户标识、原始经纬度、机位名称或 IP。API 每日清理有效时刻超过 90 天的样本。仅向有权限的管理员返回汇总数据。

## 区划和预警

[和风官方预警查询](https://dev.qweather.com/docs/api/warning/weather-alert/)使用最多两位小数的经纬度。区划采用原始 WGS84 坐标和离线多边形，考虑内环、重叠以及约 33 米的边界缓冲。查询网格可能跨界。按发布机构匹配区县、市州、省级、交界及周边来源，无法识别时标记待核对。发布单位不能证明实际影响范围，不按名称过滤跨区预警或解除官方高等级风险限制。预警按 ID 去重，排除已取消、已被替代、已过期或不在预报时段内的记录，同一标题下的不同事件仍会保留。

区划来自社区维护的公开数据，仅供参考。图形缺失、近期调整、重叠、含糊地名或跨界点需要按坐标及官方发布再次核对。机位库分区筛选在区划无法确认时沿用原索引分区。

## 区划数据库再生成

© [OpenStreetMap 贡献者](https://www.openstreetmap.org/copyright)，数据库按 [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/) 提供。来自 Geofabrik [China](https://download.geofabrik.de/asia/china.html) 和 [Taiwan](https://download.geofabrik.de/asia/taiwan.html) 同日快照。派生数据为仓库内 apps/api/admin-areas.json.gz 和 apps/web/public/photo-regions-20261220.json。前者为行政层级路径和多边形数组，每个环的第一个经纬度对以十万分之一度整数保存，后续坐标对为相对前一点的差值。后者按机位 ID 和原始坐标匹配，供小屏离线检索。

维护机使用 Python 3.11+，下载同日两个 PBF，验证 Geofabrik 校验值。输入文件名称分别包含 china 和 taiwan。脚本会复用输入旁的 .admin.osm.pbf 中间文件，更新快照请使用全新目录。更新日期时同步修改文件名、前端引用和抽样测试。

```bash
python -m pip install osmium==4.4.0 shapely==2.2.0 opencc-python-reimplemented==0.1.7
python scripts/build-admin-boundaries.py china-261220.osm.pbf taiwan-261220.osm.pbf --version 20261220 --output apps/api/admin-areas.json.gz
corepack pnpm --filter @photo-weather/api... build
node scripts/index-spot-regions.mjs
corepack pnpm --filter @photo-weather/api exec vitest run src/__tests__/point-region.test.ts
```
