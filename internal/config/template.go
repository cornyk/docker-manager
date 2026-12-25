package config

import (
	"strings"

	"github.com/cornyk/docker-manager/internal/i18n"
)

// TemplateFor returns the config template for lang. All examples are commented
// out, so a fresh template parses to an empty config.
func TemplateFor(lang string) string {
	h, ok := templateHeaders[i18n.Normalize(lang)]
	if !ok {
		h = templateHeaders[i18n.ZhCN]
	}
	return strings.TrimLeft(h, "\n") + templateExamples
}

var templateHeaders = map[string]string{
	i18n.ZhCN: `
# Docker 管理器配置文件
# 可以在界面中点击“连接”旁的 + 添加和编辑连接，也可以直接编辑本文件，
# 修改后在界面中点击“重新加载”即可生效。
# 本文件可能包含密码，请勿提交到代码仓库或发给他人。
#
# 字段说明：
#   name        显示名称，不能重复
#   type        ssh（默认，经 SSH 在服务器上执行）、local（本机）或 wsl（Windows 上的 WSL 发行版）
#   docker      可选，docker 命令，默认 docker
#   sudo        可选，是否用 sudo -n 执行 docker（需要免密 sudo）：ssh 默认 true，local 默认 false
# type: ssh 时：
#   host        服务器地址
#   port        可选，默认 22
#   user        登录用户
#   登录方式三选一（按填写的字段决定）：
#     SSH agent  key_file 和 password 都不填：使用 SSH agent 中的私钥，
#                以及 ~/.ssh/id_ed25519、id_ecdsa、id_rsa
#     私钥文件   key_file: ~/.ssh/xxx，私钥有密码时再填 passphrase
#     密码       password: "..."
#   jump        可选，经跳板机连接：host、port、user 和登录方式，写法同上
# type: wsl 时：
#   distro      发行版名称（wsl -l -v 中的名称）
#   user        可选，Linux 用户，默认 root（用 root 执行，不需要 sudo）
# 首次连接服务器或跳板机时会显示主机指纹请你确认，确认后记录在本目录的 known_hosts 中。
`,
	i18n.ZhTW: `
# Docker 管理器設定檔
# 可以在介面中點擊「連線」旁的 + 新增和編輯連線，也可以直接編輯本檔案，
# 修改後在介面中點擊「重新載入」即可生效。
# 本檔案可能包含密碼，請勿提交到程式碼儲存庫或傳給他人。
#
# 欄位說明：
#   name        顯示名稱，不能重複
#   type        ssh（預設，經 SSH 在伺服器上執行）、local（本機）或 wsl（Windows 上的 WSL 發行版）
#   docker      選填，docker 指令，預設 docker
#   sudo        選填，是否用 sudo -n 執行 docker（需要免密碼 sudo）：ssh 預設 true，local 預設 false
# type: ssh 時：
#   host        伺服器位址
#   port        選填，預設 22
#   user        登入使用者
#   登入方式三選一（依填寫的欄位決定）：
#     SSH agent  key_file 和 password 都不填：使用 SSH agent 中的私鑰，
#                以及 ~/.ssh/id_ed25519、id_ecdsa、id_rsa
#     私鑰檔案   key_file: ~/.ssh/xxx，私鑰有密碼時再填 passphrase
#     密碼       password: "..."
#   jump        選填，經跳板機連線：host、port、user 和登入方式，寫法同上
# type: wsl 時：
#   distro      發行版名稱（wsl -l -v 中的名稱）
#   user        選填，Linux 使用者，預設 root（以 root 執行，不需要 sudo）
# 首次連線伺服器或跳板機時會顯示主機指紋請你確認，確認後記錄在本目錄的 known_hosts 中。
`,
	i18n.En: `
# Docker Manager config file
# Add and edit connections in the app (the + next to "Connections"), or edit
# this file and click "Reload" in the app.
# This file may contain passwords: do not commit it or share it.
#
# Fields:
#   name        display name, must be unique
#   type        ssh (default: run on a server over SSH), local (this computer) or wsl (a WSL distribution on Windows)
#   docker      optional, the docker command, default docker
#   sudo        optional, run docker with sudo -n (needs passwordless sudo): default true for ssh, false for local
# With type: ssh
#   host        server address
#   port        optional, default 22
#   user        login user
#   One login method, chosen by the fields you fill in:
#     SSH agent  neither key_file nor password: the keys of the SSH agent,
#                and ~/.ssh/id_ed25519, id_ecdsa, id_rsa
#     key file   key_file: ~/.ssh/xxx, plus passphrase if the key is encrypted
#     password   password: "..."
#   jump        optional, connect through a jump host: host, port, user and login as above
# With type: wsl
#   distro      distribution name (as listed by wsl -l -v)
#   user        optional, Linux user, default root (runs as root, no sudo needed)
# The first connection to a server or jump host shows its key fingerprint for you
# to confirm; confirmed keys are kept in known_hosts in this folder.
`,
}

const templateExamples = `
connections:
  # - name: Production
  #   host: 10.0.1.20
  #   user: deploy
  #   key_file: ~/.ssh/id_ed25519
  #   jump:
  #     host: jump.example.com
  #     user: ops

  # - name: This computer
  #   type: local

  # - name: WSL Ubuntu
  #   type: wsl
  #   distro: Ubuntu-24.04
`
