# OpenClaw Linux 打包与迁移

这个目录把你当前的 OpenClaw Docker 部署整理成了一个适合放进 GitHub 的 Linux 部署层。

我没有把明文密钥直接放进仓库；改成了“仓库 + 加密配置包”的方式。这样你上传到 GitHub 后，在 Linux 上恢复时不用重新手填密钥，但也不会把明文密钥写进 git 历史。

## 目录说明

- `deploy/linux/.env.example`：Linux 使用的环境变量模板
- `deploy/linux/build-local.sh`：在 Linux 上基于当前仓库源码构建 `openclaw:local`
- `deploy/linux/start.sh`：用根目录 `docker-compose.yml` 启动服务
- `deploy/linux/restore-bundles.sh`：把加密包恢复成 `deploy/linux/.env` 和运行目录
- `deploy/linux/check-config.sh`：检查恢复后的配置里是否还有 Windows 路径
- `deploy/linux/package-secrets.ps1`：在你当前 Windows 机器上把现有密钥和配置打成加密包

## 一次性打包

在当前仓库根目录执行：

```powershell
powershell.exe -ExecutionPolicy Bypass -File .\deploy\linux\package-secrets.ps1
```

如果你还想把当前 agent/workspace 一起带走：

```powershell
powershell.exe -ExecutionPolicy Bypass -File .\deploy\linux\package-secrets.ps1 -IncludeWorkspace
```

脚本会提示你输入一个打包口令，并生成：

- `deploy/linux/bundles/linux.env.enc`
- `deploy/linux/bundles/openclaw-config.tar.gz.enc`
- `deploy/linux/bundles/openclaw-workspace.tar.gz.enc`（仅 `-IncludeWorkspace` 时生成）

如果某个加密包超过 GitHub 单文件大小限制，脚本会自动拆成：

- `*.enc.part01`
- `*.enc.part02`
- ...

Linux 恢复脚本会自动重新拼接，不需要你手工处理。

这些 `.enc` 文件可以提交到 GitHub；口令不要提交。

## 上传到 GitHub

建议使用私有仓库。

```bash
git add .gitignore deploy/linux
git status
git commit -m "Add Linux deployment bundle workflow"
```

如果你用 GitHub CLI：

```bash
gh repo create <your-repo-name> --private --source=. --push
```

如果你手动创建仓库：

```bash
git remote add origin <your-github-repo-url>
git push -u origin main
```

## Linux 端恢复与启动

```bash
git clone <your-github-repo-url>
cd openclaw
bash deploy/linux/build-local.sh
bash deploy/linux/restore-bundles.sh
bash deploy/linux/check-config.sh
bash deploy/linux/start.sh
```

查看运行状态：

```bash
docker compose --env-file deploy/linux/.env -f docker-compose.yml ps
docker compose --env-file deploy/linux/.env -f docker-compose.yml logs -f openclaw-gateway
```

## 迁移后的注意点

- 我已经发现你当前配置里包含 Windows 路径；恢复到 Linux 后，某些 MCP / 本地文件路径可能需要改成 Linux 路径。
- `./deploy/linux/check-config.sh` 会帮助你先找出明显的 `C:\Users\...` 路径。
- `deploy/linux/.env`、`deploy/linux/runtime/`、`state/` 都已经加入忽略，不会被误提交。

## 当前打包内容

- 当前配置：`state/config`
- 当前 workspace：`state/workspace`（如果你执行了 `-IncludeWorkspace`）
- 当前环境变量来源：优先 `.env`，其次 `start-openclaw.sh`

不会提交明文密钥，只会提交加密后的 bundles。


## 如果你想直接用官方镜像

把 `deploy/linux/.env` 里的：

```env
OPENCLAW_IMAGE=openclaw:local
```

改成你想用的镜像名，例如：

```env
OPENCLAW_IMAGE=openclaw/openclaw:latest
```

然后跳过 `bash deploy/linux/build-local.sh`，直接执行恢复和启动。
