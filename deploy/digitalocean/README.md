# DigitalOcean 一键部署

这套方案面向 **DigitalOcean Droplet**，不是 App Platform。

原因很简单：你的 OpenClaw 现在不仅是代码，还要带上 **加密后的配置与 workspace**，并且更适合跑在一台有持久磁盘的 Linux 主机上。

## 最快路径

1. 把当前仓库推到 GitHub
2. 在 DigitalOcean 创建一台 Ubuntu Droplet
3. 把 `deploy/digitalocean/cloud-init.template.yaml` 里的占位符替换掉
4. 把替换后的内容粘贴到 Droplet 的 **User data / Cloud-init**
5. 开机后它会自动：
   - 安装 Docker
   - 克隆你的 GitHub 仓库
   - 恢复加密 bundles
   - 需要时构建 `openclaw:local`
   - 启动 `docker compose`

## 需要替换的值

- `OPENCLAW_GITHUB_REPO`：你的 GitHub 仓库地址
- `OPENCLAW_GITHUB_BRANCH`：通常是 `main`
- `OPENCLAW_REPO_DIR`：服务器上的部署目录，默认 `/opt/openclaw`
- `OPENCLAW_BUNDLE_PASSPHRASE`：你刚才打包 bundles 用的口令

## 私有仓库 vs 公开仓库

- **更安全**：私有仓库
- **更省事**：公开仓库 + 保密 bundle 口令

如果仓库是私有的，Droplet 首次启动时还需要有权限克隆 GitHub 仓库；最简单的方式是先把仓库做成公开，确认部署没问题后再决定是否收回。

## 部署后检查

连上 Droplet 后执行：

```bash
cd /opt/openclaw
docker compose --env-file deploy/linux/.env -f docker-compose.yml ps
docker compose --env-file deploy/linux/.env -f docker-compose.yml logs -f openclaw-gateway
```

如果 cloud-init 执行失败：

```bash
tail -n 200 /var/log/openclaw-bootstrap.log
journalctl -u cloud-final -n 200 --no-pager
```

## 更新部署

以后你只需要在服务器上：

```bash
cd /opt/openclaw
git pull
bash deploy/digitalocean/bootstrap.sh
```

它会重新恢复加密 bundle、按需重建镜像并拉起服务。
