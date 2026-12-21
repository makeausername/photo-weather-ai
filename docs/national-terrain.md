# 逐光天气全国地形计算与服务器验收

高德底图、搜索、选点和现有凭据不变。API 按机位的 WGS84 经纬度请求内部地形服务，其他地图坐标必须先走现有转换流程。预报和地形面板共用区域计算，未启用全国库时保留旧 DEM 和已配置的公共高程回退。地形数据不写进镜像，网站请求不触发瓦片下载。

## 服务器测试

按现有安装目录执行，示例为 /opt/photo-weather-ai。脚本沿用独立或共享网关设置。先检查生产工作树与磁盘，自行保留本地改动。更新会按既有脚本备份和重建网站。仅更新代码不会下载全国数据。

```bash
cd /opt/photo-weather-ai
git status --short
df -h .
DEPLOY_BRANCH=main bash scripts/update.sh
bash scripts/national-dem.sh plan
```

[Copernicus 公共 COG 目录](https://registry.opendata.aws/copernicus-dem/)按 72°E 至 137°E、3°N 至 55°N 的带缓冲矩形检索。矩形只用于文件筛选，包含部分周边地区。基线为 2,504 个主 TIFF，共 85,318,716,657 字节，约 85.32 GB。以当次 plan 为准。建议另留 120 GB 可用空间，长期保留多个数据版本需要更多。镜像需要访问 Docker、Python 包源，导入需要通过 HTTPS 访问 copernicus-dem-30m.s3.amazonaws.com。共享服务器建议至少为导入和计算另留 4 核、8 GB 内存及 SSD，按负载实测调整。

### 先私下试算

在稳定终端或 tmux 中执行。prepare 构建计算镜像，下载并逐块检查，生成独立的候选版本。不会重启运行中的网站或切换活动数据。sample 先读候选，若无候选则读当前全国版本。参数依次为 WGS84 纬度、经度。返回结果按经度、纬度打印。

```bash
bash scripts/national-dem.sh prepare
bash scripts/national-dem.sh sample 33.72084 111.64365
bash scripts/national-dem.sh sample 51.52 123.45
bash scripts/national-dem.sh sample 33.5 111.9998
```

更换为实际机位，核对真北方向、海拔和有效方向数。遇限流或掉线后可重跑 `DEM_WORKERS=2 bash scripts/national-dem.sh prepare`。并行数可设 1 至 8，默认 4。已完整下载且校验通过的文件会复用，未完成的单块重新下载。首次安装按新增文件大小另留 10 GB 安全空间。旧版本及旧导入目录不会被清除。

### 切换和回退

面向公众开放前应核实服务器所在地、地图内容与授权适用范围，见[天地图评估](tianditu-evaluation.md)。确认可以启用后执行下列操作。activate 复核所有文件 SHA-256，试算通过后切换版本，设置 .env.production 中的 ENABLE_TERRAIN_DEM=true 并重建地形和 API 容器。API 会有短暂停顿。已开启的独立天文服务保持原设置，单独开启地形不要求 JPL 星历。不要与其他更新脚本同时运行。

```bash
bash scripts/national-dem.sh activate
bash scripts/national-dem.sh status
```

- status 核对容器内运行版本、8 个分散机位和 API 开关。通过后在后台地形检查中输入自己的机位，核对 GLO-30、版本、有效方向和预报海拔。手机重新请求预报，核对云海页谷地剖面和朝霞、晚霞、银河判断。缺测时应明确提示。
- `bash scripts/national-dem.sh verify` 离线核验当前全国版索引和每块摘要，会读取全库。
- `bash scripts/national-dem.sh rollback` 切回上次指针并重建相关服务。初次回退到 legacy，继续沿用原地形来源。地形容器和开关保留。若没有旧库，按原有公共高程设置回退。此操作不回退网站代码。
- 若切换后重启失败，修正容器问题后重跑 activate，或执行 rollback。无需重新下载。若只有候选版本且还未启用，可直接继续使用旧库。
- `bash scripts/national-dem.sh install` 合并下载和启用，适用于确认可以直接切换的环境。后续常规更新不自动更新地形库。
- 存储在 deploy/terrain-dem/national 下，tiles 为按来源版本共享的文件，active、pending、previous 分别指向当前、候选和前一版本。保留独立备份，数据库备份不包含栅格。不要删掉仍被索引引用的瓦片。

## 精度和故障边界

- 来源为 [Copernicus DEM GLO-30](https://dataspace.copernicus.eu/explore-data/data-collections/copernicus-contributing-missions/collections-description/COP-DEM)，约 30 m **地表**模型，海拔基准 EGM2008。部分区域包括建筑和林冠。纬向 1 角秒，较高纬度源文件经向采样会变稀，虚拟索引统一像元中心并重采样。格距不能当作垂直误差。
- 导入检查来源 ETag、长度、可用的单段 MD5、坐标、尺寸、逐块可读性、值域，再记录 SHA-256。数量相同的目录核对基线文件名指纹。升级不接受缺失已安装瓦片。没有公开源文件的海域等不补零。目录完整无法保证每个户外落脚点的测绘准确度。
- 机位取所在栅格，1、3、5 km 统计按椭球距离计算，每圈有效率至少 95%。5 km 内最低点为候选谷地，最高点为高地方向，最低点也可能是水面或平地。谷地剖面横跨 10 km 共 401 点。地图显示使用约 100 m 网格和 100 m 等高距，预报不从插值图反推海拔。10、20 km 起伏按射线抽样。
- 方位从真北顺时针每度一条。每条 377 次采样，从 60 m 至 30 km，按距离分段取样，含地球曲率、近似折射和 1.6 m 观察高度。缺测射线保持未知。日出、日落用各日太阳方位及低角度光路模型，银河用对应窗口的银心方位和高度。百米内高差达到 100 m 会降低机位海拔置信度。人工海拔优先，差异超过 5 m 不套用按原栅格中心高程算出的地平线。
- 云层来自已启用的气象服务。地形可用时仍可能没有云层或星历。近景树木、建筑、山尖、窄脊、GPS 漂移和远于 30 km 的高峰会影响实际视野。请结合实地判断。

[许可与署名](https://documentation.dataspace.copernicus.eu/APIs/SentinelHub/Data/DEM/resources/license/License-COPDEM-30.pdf)

produced using Copernicus WorldDEM-30 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA; all rights reserved.
