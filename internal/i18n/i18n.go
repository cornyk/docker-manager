// Package i18n translates backend messages (errors, dialog titles, …).
// UI strings live in frontend/i18n.js; both sides use the same language codes.
package i18n

import (
	"fmt"
	"strings"
	"sync/atomic"
)

// Supported languages.
const (
	ZhCN = "zh-CN"
	ZhTW = "zh-TW"
	En   = "en"
)

// Languages lists the supported languages.
var Languages = []string{ZhCN, ZhTW, En}

var current atomic.Value

func init() { current.Store(ZhCN) }

// Normalize maps a system or user language tag to a supported language.
// Traditional Chinese regions map to zh-TW, other Chinese to zh-CN, the rest to en.
func Normalize(lang string) string {
	l := strings.ToLower(strings.ReplaceAll(strings.TrimSpace(lang), "_", "-"))
	switch {
	case l == "":
		return ""
	case strings.HasPrefix(l, "zh-tw"), strings.HasPrefix(l, "zh-hk"), strings.HasPrefix(l, "zh-mo"), strings.HasPrefix(l, "zh-hant"):
		return ZhTW
	case strings.HasPrefix(l, "zh"):
		return ZhCN
	default:
		return En
	}
}

// Set switches the current language. Empty input is ignored.
func Set(lang string) {
	if n := Normalize(lang); n != "" {
		current.Store(n)
	}
}

// Current returns the current language.
func Current() string { return current.Load().(string) }

// T returns the message for key in the current language, formatted with args.
// It falls back to Simplified Chinese and then to the key itself.
func T(key string, args ...any) string {
	m, ok := messages[key]
	if !ok {
		return key
	}
	s := m[Current()]
	if s == "" {
		s = m[ZhCN]
	}
	if len(args) > 0 {
		return fmt.Sprintf(s, args...)
	}
	return s
}

// Errorf returns a translated error. The last error argument, if any, is
// wrapped so errors.Is / errors.As keep working.
func Errorf(key string, args ...any) error {
	msg := T(key, args...)
	for i := len(args) - 1; i >= 0; i-- {
		if err, ok := args[i].(error); ok {
			return &wrapped{msg: msg, err: err}
		}
	}
	return &wrapped{msg: msg}
}

type wrapped struct {
	msg string
	err error
}

func (w *wrapped) Error() string { return w.msg }
func (w *wrapped) Unwrap() error { return w.err }

type msg = map[string]string

var messages = map[string]msg{
	// Config
	"cfg.parse":           {ZhCN: "配置文件格式错误: %v", ZhTW: "設定檔格式錯誤: %v", En: "Invalid config file: %v"},
	"cfg.unknownfield":    {ZhCN: "第 %s 行：未知字段 %s", ZhTW: "第 %s 行：未知欄位 %s", En: "line %s: unknown field %s"},
	"cfg.nth":             {ZhCN: "第 %d 个连接", ZhTW: "第 %d 個連線", En: "connection #%d"},
	"cfg.dup":             {ZhCN: "连接名称重复: %s", ZhTW: "連線名稱重複: %s", En: "Duplicate connection name: %s"},
	"cfg.notfound":        {ZhCN: "连接不存在: %s", ZhTW: "連線不存在: %s", En: "Connection not found: %s"},
	"cfg.noname":          {ZhCN: "缺少 name", ZhTW: "缺少 name", En: "missing name"},
	"cfg.nohost":          {ZhCN: "缺少 %s", ZhTW: "缺少 %s", En: "missing %s"},
	"cfg.badhost":         {ZhCN: "%s 只填主机名或 IP，不要带协议、路径或端口: %q", ZhTW: "%s 只填主機名稱或 IP，不要帶協定、路徑或連接埠: %q", En: "%s must be a host name or IP, without scheme, path or port: %q"},
	"cfg.badport":         {ZhCN: "%s 需要在 1 到 65535 之间: %d", ZhTW: "%s 需介於 1 到 65535 之間: %d", En: "%s must be between 1 and 65535: %d"},
	"cfg.badporttext":     {ZhCN: "%s 需要是数字: %q", ZhTW: "%s 必須是數字: %q", En: "%s must be a number: %q"},
	"cfg.nouser":          {ZhCN: "缺少 %s", ZhTW: "缺少 %s", En: "missing %s"},
	"cfg.authboth":        {ZhCN: "%[1]spassword 和 %[1]skey_file 只能填一个：用密码登录就删掉 key_file，用私钥登录就删掉 password", ZhTW: "%[1]spassword 和 %[1]skey_file 只能填一個：用密碼登入就刪掉 key_file，用私鑰登入就刪掉 password", En: "set either %[1]spassword or %[1]skey_file, not both (remove key_file for password login, password for key login)"},
	"cfg.passphrasenokey": {ZhCN: "%[1]spassphrase 是私钥文件的密码，需要同时填写 %[1]skey_file", ZhTW: "%[1]spassphrase 是私鑰檔案的密碼，需要同時填寫 %[1]skey_file", En: "%[1]spassphrase is the passphrase of %[1]skey_file, which is missing"},
	"cfg.nopassword":      {ZhCN: "缺少 %spassword（密码登录）", ZhTW: "缺少 %spassword（密碼登入）", En: "missing %spassword (password login)"},
	"cfg.nokeyfile":       {ZhCN: "缺少 %skey_file（私钥文件登录）", ZhTW: "缺少 %skey_file（私鑰檔案登入）", En: "missing %skey_file (key file login)"},
	"cfg.badauth":         {ZhCN: "未知的登录方式 %q", ZhTW: "未知的登入方式 %q", En: "unknown login method %q"},
	"cfg.badtype":         {ZhCN: "type 只能是 ssh、local 或 wsl: %q", ZhTW: "type 只能是 ssh、local 或 wsl: %q", En: "type must be ssh, local or wsl: %q"},
	"cfg.fieldnotfor":     {ZhCN: "%s 不适用于 type: %s，请删掉这一项", ZhTW: "%s 不適用於 type: %s，請刪掉這一項", En: "%s does not apply to type: %s; remove it"},
	"cfg.nodistro":        {ZhCN: "缺少 distro（WSL 发行版名称）", ZhTW: "缺少 distro（WSL 發行版名稱）", En: "missing distro (the WSL distribution)"},
	"cfg.baddistro":       {ZhCN: "WSL 发行版名称不合法: %q", ZhTW: "WSL 發行版名稱不合法: %q", En: "Invalid WSL distribution name: %q"},
	"cfg.baddocker":       {ZhCN: "docker 命令不合法: %q", ZhTW: "docker 指令不合法: %q", En: "Invalid docker command: %q"},
	"cfg.write":           {ZhCN: "保存配置文件失败: %v", ZhTW: "儲存設定檔失敗: %v", En: "Failed to save the config file: %v"},
	"cfg.broken":          {ZhCN: "配置文件当前有错误，请先在文本编辑器中修正: %v", ZhTW: "設定檔目前有錯誤，請先在文字編輯器中修正: %v", En: "The config file has errors; fix it in a text editor first: %v"},
	"cfg.pathunknown":     {ZhCN: "配置文件路径未知", ZhTW: "設定檔路徑未知", En: "Config file path is unknown"},
	"cfg.notloaded":       {ZhCN: "配置尚未加载", ZhTW: "設定尚未載入", En: "Config not loaded"},
	"cfg.templatefail":    {ZhCN: "创建配置模板失败: %v", ZhTW: "建立設定範本失敗: %v", En: "Failed to create config template: %v"},
	"cfg.settingsfail":    {ZhCN: "保存设置失败: %v", ZhTW: "儲存設定失敗: %v", En: "Failed to save settings: %v"},

	// Connecting
	"role.server":       {ZhCN: "服务器", ZhTW: "伺服器", En: "server"},
	"role.jump":         {ZhCN: "跳板机", ZhTW: "跳板機", En: "jump host"},
	"net.refused":       {ZhCN: "无法连接到%s %s：连接被拒绝，请检查地址、端口以及 SSH 服务是否在运行", ZhTW: "無法連線到%s %s：連線被拒絕，請檢查位址、連接埠以及 SSH 服務是否在執行", En: "Cannot connect to %s %s: connection refused; check the address, the port and that SSH is running"},
	"net.timeout":       {ZhCN: "连接 %s 超时，请检查地址和网络", ZhTW: "連線 %s 逾時，請檢查位址與網路", En: "Connecting to %s timed out; check the address and network"},
	"net.dns":           {ZhCN: "无法解析主机名 %s", ZhTW: "無法解析主機名稱 %s", En: "Cannot resolve host name %s"},
	"net.lost":          {ZhCN: "与服务器的连接已断开: %v", ZhTW: "與伺服器的連線已中斷: %v", En: "Lost the connection to the server: %v"},
	"ssh.auth.password": {ZhCN: "%s %s 登录失败：用户名或密码不正确", ZhTW: "%s %s 登入失敗：使用者名稱或密碼不正確", En: "Login to %s %s failed: wrong user or password"},
	"ssh.auth.key":      {ZhCN: "%s %s 登录失败：不接受这个私钥（或用户名不对）。请确认对应的公钥已加入 authorized_keys", ZhTW: "%s %s 登入失敗：不接受這個私鑰（或使用者名稱不對）。請確認對應的公鑰已加入 authorized_keys", En: "Login to %s %s failed: it does not accept this key (or the user is wrong). Check that the public key is in authorized_keys"},
	"ssh.auth.agent":    {ZhCN: "%s %s 登录失败：不接受 SSH agent 和 ~/.ssh 默认私钥中的任何一个（或用户名不对）。可以用 ssh-add -l 查看 agent 里的私钥，或改用私钥文件、密码登录", ZhTW: "%s %s 登入失敗：不接受 SSH agent 和 ~/.ssh 預設私鑰中的任何一個（或使用者名稱不對）。可以用 ssh-add -l 查看 agent 裡的私鑰，或改用私鑰檔案、密碼登入", En: "Login to %s %s failed: it accepts none of the SSH agent's keys or the default keys in ~/.ssh (or the user is wrong). List the agent's keys with ssh-add -l, or log in with a key file or a password"},
	"ssh.noauth":        {ZhCN: "所选登录方式缺少私钥文件或密码", ZhTW: "所選登入方式缺少私鑰檔案或密碼", En: "The chosen login method needs a key file or a password"},
	"ssh.noagent":       {ZhCN: "没有可用的 SSH agent 私钥：agent 没有运行或其中没有私钥，~/.ssh 下也没有可直接使用的默认私钥。请先执行 ssh-add 添加私钥，或改用私钥文件、密码登录", ZhTW: "沒有可用的 SSH agent 私鑰：agent 沒有執行或其中沒有私鑰，~/.ssh 下也沒有可直接使用的預設私鑰。請先執行 ssh-add 加入私鑰，或改用私鑰檔案、密碼登入", En: "No SSH agent keys: the agent is not running or holds no keys, and ~/.ssh has no default key usable without a passphrase. Add a key with ssh-add, or log in with a key file or a password"},
	"ssh.passphrase":    {ZhCN: "私钥有密码保护，请填写私钥密码", ZhTW: "私鑰有密碼保護，請填寫私鑰密碼", En: "The private key is encrypted; enter its passphrase"},
	"ssh.keyfile":       {ZhCN: "无法读取私钥 %s: %v", ZhTW: "無法讀取私鑰 %s: %v", En: "Cannot read the private key %s: %v"},
	"ssh.changed":       {ZhCN: "%s 的主机密钥和之前记录的不一致（现在是 %s %s）。可能是服务器重装，也可能是有人冒充。确认是服务器更换了密钥后，请从 known_hosts 中删除旧记录再连接", ZhTW: "%s 的主機金鑰和先前記錄的不一致（現在是 %s %s）。可能是伺服器重裝，也可能是有人冒充。確認是伺服器更換了金鑰後，請從 known_hosts 中刪除舊記錄再連線", En: "The host key of %s differs from the recorded one (now %s %s). The server may have been reinstalled, or someone may be impersonating it. If you are sure the key changed legitimately, remove the old entry from known_hosts and connect again"},
	"ssh.unknownkey":    {ZhCN: "尚未确认 %s 的主机密钥", ZhTW: "尚未確認 %s 的主機金鑰", En: "The host key of %s has not been confirmed"},
	"ssh.keymismatch":   {ZhCN: "主机密钥在确认期间发生了变化，请重新连接", ZhTW: "主機金鑰在確認期間發生了變化，請重新連線", En: "The host key changed while you were confirming it; connect again"},
	"ssh.reach":         {ZhCN: "跳板机无法连接到服务器 %s: %v", ZhTW: "跳板機無法連線到伺服器 %s: %v", En: "The jump host cannot reach the server %s: %v"},
	"ssh.closed":        {ZhCN: "%s %s 在登录前断开了连接。可能是登录失败次数过多被暂时限制，或 sshd 不允许这个用户或来源地址，请稍后再试或联系运维", ZhTW: "%s %s 在登入前中斷了連線。可能是登入失敗次數過多被暫時限制，或 sshd 不允許這個使用者或來源位址，請稍後再試或聯絡維運", En: "The %s %s closed the connection before login. It may be temporarily blocking you after failed logins, or not allow this user or source address; try again later or ask your ops team"},
	"ssh.fail":          {ZhCN: "无法连接到%s %s: %v", ZhTW: "無法連線到%s %s: %v", En: "Cannot connect to the %s %s: %v"},
	"local.nodocker":    {ZhCN: "本机找不到 docker 命令 %q。请确认已安装 Docker（Docker Desktop、OrbStack、Colima 等），或在连接中填写 docker 命令的完整路径", ZhTW: "本機找不到 docker 指令 %q。請確認已安裝 Docker（Docker Desktop、OrbStack、Colima 等），或在連線中填寫 docker 指令的完整路徑", En: "The docker command %q was not found on this computer. Install Docker (Docker Desktop, OrbStack, Colima, …) or enter the full path of the docker command in the connection"},
	"wsl.windowsonly":   {ZhCN: "WSL 连接只能在 Windows 上使用", ZhTW: "WSL 連線只能在 Windows 上使用", En: "WSL connections work on Windows only"},
	"wsl.missing":       {ZhCN: "找不到 wsl.exe：这台电脑没有安装 WSL", ZhTW: "找不到 wsl.exe：這台電腦沒有安裝 WSL", En: "wsl.exe was not found: WSL is not installed on this computer"},
	"wsl.list":          {ZhCN: "无法列出 WSL 发行版: %v", ZhTW: "無法列出 WSL 發行版: %v", En: "Cannot list the WSL distributions: %v"},
	"probe.fail":        {ZhCN: "docker 命令执行失败: %s", ZhTW: "docker 指令執行失敗: %s", En: "The docker command failed: %s"},
	"probe.failhint":    {ZhCN: "docker 命令执行失败: %s\n%s", ZhTW: "docker 指令執行失敗: %s\n%s", En: "The docker command failed: %s\n%s"},

	// Commands
	"cmd.empty":   {ZhCN: "没有要执行的命令", ZhTW: "沒有要執行的指令", En: "No command to run"},
	"cmd.timeout": {ZhCN: "命令执行超时，已停止", ZhTW: "指令執行逾時，已停止", En: "The command timed out and was stopped"},
	"cmd.stopped": {ZhCN: "命令已停止", ZhTW: "指令已停止", En: "The command was stopped"},
	"cmd.signal":  {ZhCN: "命令没有正常结束（信号 %s）：进程被终止，或连接中断", ZhTW: "指令沒有正常結束（訊號 %s）：程序被終止，或連線中斷", En: "The command did not end normally (signal %s): the process was killed, or the connection broke"},

	// Hints for known docker errors
	"hint.sudopw":     {ZhCN: "sudo 需要密码。本工具用 sudo -n 执行 docker，需要配置免密 sudo（例如 /etc/sudoers.d/ 中加入 “用户名 ALL=(ALL) NOPASSWD: ALL”），或在连接设置中关闭“使用 sudo”", ZhTW: "sudo 需要密碼。本工具用 sudo -n 執行 docker，需要設定免密碼 sudo（例如在 /etc/sudoers.d/ 中加入「使用者 ALL=(ALL) NOPASSWD: ALL」），或在連線設定中關閉「使用 sudo」", En: "sudo asks for a password. The app runs docker with sudo -n and needs passwordless sudo (e.g. \"user ALL=(ALL) NOPASSWD: ALL\" in /etc/sudoers.d/), or turn off \"Use sudo\" in the connection"},
	"hint.nosudo":     {ZhCN: "服务器上没有 sudo 命令。请在连接设置中关闭“使用 sudo”（登录用户需要在 docker 组里，或直接用 root 登录）", ZhTW: "伺服器上沒有 sudo 指令。請在連線設定中關閉「使用 sudo」（登入使用者需要在 docker 群組裡，或直接以 root 登入）", En: "sudo is not installed on the server. Turn off \"Use sudo\" in the connection (the user then has to be in the docker group, or log in as root)"},
	"hint.sudoers":    {ZhCN: "登录用户没有 sudo 权限。请让管理员把它加入 sudoers，或在连接设置中关闭“使用 sudo”", ZhTW: "登入使用者沒有 sudo 權限。請讓管理員把它加入 sudoers，或在連線設定中關閉「使用 sudo」", En: "The user may not use sudo. Ask an administrator to add it to sudoers, or turn off \"Use sudo\" in the connection"},
	"hint.socket":     {ZhCN: "没有访问 Docker 的权限。请在连接设置中打开“使用 sudo”，或把登录用户加入 docker 组", ZhTW: "沒有存取 Docker 的權限。請在連線設定中開啟「使用 sudo」，或把登入使用者加入 docker 群組", En: "No permission to use Docker. Turn on \"Use sudo\" in the connection, or add the user to the docker group"},
	"hint.daemon":     {ZhCN: "Docker 服务没有运行或无法访问。请在服务器上检查 systemctl status docker；本机请先启动 Docker Desktop 等", ZhTW: "Docker 服務沒有執行或無法存取。請在伺服器上檢查 systemctl status docker；本機請先啟動 Docker Desktop 等", En: "The Docker daemon is not running or cannot be reached. Check systemctl status docker on the server, or start Docker Desktop (or similar) on this computer"},
	"hint.nodocker":   {ZhCN: "找不到 docker 命令 %q。请确认已安装 Docker，或在连接设置中填写完整路径（用 sudo 时 PATH 由 sudo 的 secure_path 决定）", ZhTW: "找不到 docker 指令 %q。請確認已安裝 Docker，或在連線設定中填寫完整路徑（使用 sudo 時 PATH 由 sudo 的 secure_path 決定）", En: "The docker command %q was not found. Check that Docker is installed, or enter its full path in the connection (with sudo, PATH is sudo's secure_path)"},
	"hint.nocompose":  {ZhCN: "没有安装 Docker Compose（docker compose 插件或 docker-compose）。如果只给登录用户装在了 ~/.docker/cli-plugins，sudo 是找不到的，需要装到 /usr/local/lib/docker/cli-plugins 等系统目录", ZhTW: "沒有安裝 Docker Compose（docker compose 外掛或 docker-compose）。如果只為登入使用者裝在 ~/.docker/cli-plugins，sudo 是找不到的，需要裝到 /usr/local/lib/docker/cli-plugins 等系統目錄", En: "Docker Compose is not installed (the docker compose plugin or docker-compose). If it is only in the user's ~/.docker/cli-plugins, sudo does not find it: install it to a system folder such as /usr/local/lib/docker/cli-plugins"},
	"hint.nobuildx":   {ZhCN: "没有安装 Docker Buildx 插件，构建、构建记录和构建器管理需要它", ZhTW: "沒有安裝 Docker Buildx 外掛，建置、建置記錄和建置器管理需要它", En: "The Docker Buildx plugin is not installed; builds, build records and builders need it"},
	"hint.notmanager": {ZhCN: "这台机器不是 Swarm 管理节点，服务、Stack、节点等只能在管理节点上管理", ZhTW: "這台機器不是 Swarm 管理節點，服務、Stack、節點等只能在管理節點上管理", En: "This machine is not a swarm manager; services, stacks and nodes are managed on manager nodes"},
	"hint.noswarm":    {ZhCN: "这台机器没有加入 Swarm 集群，可以在“概况”中初始化或加入", ZhTW: "這台機器沒有加入 Swarm 叢集，可以在「概況」中初始化或加入", En: "This machine is not part of a swarm; initialize or join one under Overview"},
	"hint.nodistro":   {ZhCN: "找不到 WSL 发行版 %q，请用 wsl -l -v 查看名称", ZhTW: "找不到 WSL 發行版 %q，請用 wsl -l -v 查看名稱", En: "The WSL distribution %q does not exist; see wsl -l -v for the names"},
	"hint.login":      {ZhCN: "镜像仓库拒绝访问：镜像名不对，或需要先登录（“仓库登录”）。注意使用 sudo 时登录信息保存在 root 用户下", ZhTW: "映像倉庫拒絕存取：映像名稱不對，或需要先登入（「倉庫登入」）。注意使用 sudo 時登入資訊儲存在 root 使用者下", En: "The registry refused access: the image name is wrong, or you need to log in first (Registry login). With sudo, logins are stored for root"},
	"hint.ratelimit":  {ZhCN: "镜像仓库限制了拉取次数，请稍后再试，或登录后再拉取", ZhTW: "映像倉庫限制了拉取次數，請稍後再試，或登入後再拉取", En: "The registry rate-limited pulls; try again later, or log in first"},
	"hint.nospace":    {ZhCN: "磁盘空间不足，可以在“概况与清理”中清理不用的镜像和构建缓存", ZhTW: "磁碟空間不足，可以在「概況與清理」中清理不用的映像和建置快取", En: "No space left on the disk; remove unused images and build cache under Overview & cleanup"},
	"hint.inuse":      {ZhCN: "还有容器在使用这个镜像，先删除这些容器，或勾选“强制删除”", ZhTW: "還有容器在使用這個映像，先刪除這些容器，或勾選「強制刪除」", En: "Containers still use this image; remove them first, or choose Force"},
	"hint.nameused":   {ZhCN: "这个容器名已经被占用，换一个名称，或先删除同名容器", ZhTW: "這個容器名稱已被使用，換一個名稱，或先刪除同名容器", En: "The container name is taken; choose another one or remove that container first"},
	"hint.port":       {ZhCN: "端口已被占用，换一个主机端口，或先停止占用它的容器或程序", ZhTW: "連接埠已被占用，換一個主機連接埠，或先停止占用它的容器或程式", En: "The port is in use; choose another host port, or stop what uses it"},

	// Files
	"file.read":         {ZhCN: "读取文件失败: %v", ZhTW: "讀取檔案失敗: %v", En: "Cannot read the file: %v"},
	"file.write":        {ZhCN: "写入文件失败: %v", ZhTW: "寫入檔案失敗: %v", En: "Cannot write the file: %v"},
	"file.isdir":        {ZhCN: "%s 是文件夹，请选择文件", ZhTW: "%s 是資料夾，請選擇檔案", En: "%s is a folder; choose a file"},
	"file.notdir":       {ZhCN: "%s 不是文件夹", ZhTW: "%s 不是資料夾", En: "%s is not a folder"},
	"file.notar":        {ZhCN: "收到的内容不是 tar 归档: %v", ZhTW: "收到的內容不是 tar 封存: %v", En: "The output is not a tar archive: %v"},
	"file.notfile":      {ZhCN: "%s 不是单个文件；下载文件夹时请保存为 tar 归档", ZhTW: "%s 不是單一檔案；下載資料夾時請儲存為 tar 封存", En: "%s is not a single file; save folders as a tar archive"},
	"file.dockerignore": {ZhCN: ".dockerignore 有错误: %v", ZhTW: ".dockerignore 有錯誤: %v", En: ".dockerignore has an error: %v"},
	"file.badpath":      {ZhCN: "文件路径不合法: %q", ZhTW: "檔案路徑不合法: %q", En: "Invalid file path: %q"},
	"file.readserver":   {ZhCN: "读取 %s 失败: %s", ZhTW: "讀取 %s 失敗: %s", En: "Cannot read %s: %s"},
	"file.writeserver":  {ZhCN: "写入 %s 失败: %s", ZhTW: "寫入 %s 失敗: %s", En: "Cannot write %s: %s"},
	"file.toolarge":     {ZhCN: "%s 太大，无法在这里编辑", ZhTW: "%s 太大，無法在這裡編輯", En: "%s is too large to edit here"},

	"app.title": {ZhCN: "Docker 管理器", ZhTW: "Docker 管理器", En: "Docker Manager"},

	// macOS menu
	"menu.edit": {ZhCN: "编辑", ZhTW: "編輯", En: "Edit"},
}
