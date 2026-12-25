# Docker 管理器

[English](README.md) | 简体中文

用图形界面完成平时用 docker 命令做的事：容器、Compose、镜像、构建、数据卷、网络、Swarm（服务、Stack、节点、Secret、Config）、清理、事件、仓库登录、Context 和插件。支持经 SSH（可经跳板机）管理服务器、管理本机，以及 Windows 上的 WSL 发行版。

![容器列表](docs/screenshots/containers-zh-CN.png)

## 特点

- **一切都是 docker 命令**：每个操作都执行 docker 命令（服务器上用 `sudo -n docker`），和你在终端里敲的一样；服务器上已有的仓库登录、compose 文件和 `.env` 直接生效。底栏显示上一条命令，“命令记录”里可以复制每一条（密码类参数已遮掉）。
- **连接方式**：SSH（密码、私钥、SSH agent 三选一，可经跳板机）、本机、WSL（`wsl.exe -d <发行版> -u root`）。首次连接会让你确认主机指纹。
- **容器**：按 Compose 项目分组，实时 CPU / 内存；启动、停止、重启、暂停、强制停止、删除、改名、修改配置、保存为镜像、导出、端口映射、等待退出；日志（跟随、筛选、按级别着色、保存）、终端（`exec -it`、`attach`）、文件浏览和上传下载（`docker cp`）、进程、文件变更、Inspect。用表单运行新容器，“其他参数”可以加任何选项。
- **Compose**：从容器标签找到项目、compose 文件和 env 文件，按原来的参数执行所有 compose 命令：up -d、pull、build、push、重启、stop、down、scale、run、exec、attach、cp、commit、export、stats、events、volumes、watch、wait、publish、bridge convert 等（服务器上的 Compose 版本支持才显示）；可以直接查看和修改服务器上的 compose 文件，查看合并后的配置。
- **镜像与构建**：拉取（可搜索 Docker Hub）、推送、打标签、删除、清理、导出 / 导入归档、从文件系统导入；构建可以用本机目录（按 `.dockerignore` 打包上传）或服务器上的目录；buildx 构建器、构建记录、构建缓存、bake、imagetools 和 manifest。
- **Swarm**：初始化、加入、离开、令牌、解锁、证书；服务（创建、扩缩容、更新、滚动重启、回滚、日志、任务）、Stack 部署和查看 compose 文件合并后的配置、节点（排空、升降级、标签）、Secret 和 Config（内容经标准输入传入）、集群数据卷可用性。
- **命令面板**：没有专门界面的命令也能直接执行，输出在窗口里显示，交互式命令打开终端。
- 删除、停止、清理这类操作执行前都会确认，并显示将要执行的命令。
- 简体中文、繁体中文、English；浅色、深色、跟随系统。空闲 30 分钟自动断开（自动刷新、跟随日志和终端会保持连接）。

## 下载

在 [Releases](../../releases) 下载：

| 系统 | 文件 |
|---|---|
| macOS（Apple 芯片 / Intel） | `dm-<版本>-darwin-arm64.zip` / `-darwin-amd64.zip`，解压后得到 “Docker Manager.app” |
| Windows（x64 / ARM） | `dm-<版本>-windows-amd64.exe` / `-windows-arm64.exe` |
| Linux（x64 / ARM） | `docker-manager_<版本>_amd64.deb` / `_arm64.deb`，或直接运行的 `dm-<版本>-linux-amd64` |

macOS 包没有签名：第一次打开时在“系统设置 → 隐私与安全性”中点“仍要打开”，或执行 `xattr -dr com.apple.quarantine "/Applications/Docker Manager.app"`。

## 服务器上需要什么

- docker 命令（Docker 20.10 及以上，测试覆盖 20.10、23.0、24.0、25.0、26.1、27.5、28.5、29）；Compose 和 Buildx 插件用到时才需要（也支持独立的 `docker-compose`）。
- 默认通过 `sudo -n docker` 执行，需要**免密码 sudo**；用 root 登录时不加 sudo；登录用户在 docker 组里时可以在连接设置中关闭 sudo。
- Compose 插件只装在登录用户的 `~/.docker/cli-plugins` 时，`sudo docker compose` 找不到它，连接测试会提示。

## 配置文件

连接保存在配置文件里（可以在程序里添加和编辑，也可以手动编辑）：

- macOS：`~/Library/Application Support/docker-manager/config.yaml`
- Windows：`%AppData%\docker-manager\config.yaml`
- Linux：`~/.config/docker-manager/config.yaml`

```yaml
connections:
  - name: 生产 · app-01
    host: 10.0.1.20
    user: deploy
    key_file: ~/.ssh/id_ed25519
    jump:                 # 可选：跳板机
      host: jump.example.com
      user: ops
  - name: 本机
    type: local
  - name: WSL Ubuntu
    type: wsl
    distro: Ubuntu-24.04
```

字段说明见新建配置文件时生成的注释。文件可能包含密码，权限为 0600，请勿提交到代码仓库。

## 开发

见 [CONTRIBUTING.md](CONTRIBUTING.md)。技术栈：Go + Wails v2，前端是原生 HTML / CSS / JS（Alpine.js、xterm.js），没有构建步骤。

## 许可

MIT，见 [LICENSE](LICENSE)。第三方组件见 [THIRD_PARTY_NOTICES.txt](THIRD_PARTY_NOTICES.txt)。Docker 是 Docker, Inc. 的商标；本项目与 Docker, Inc. 无关。
