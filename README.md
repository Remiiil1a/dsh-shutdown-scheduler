# 电源与会话（dsh-shutdown-scheduler）

给 DeepSeek Harness 的侧边栏加一个「电源与会话」入口，点开后在主区域选择并安排 **关机、重启、注销登录**。设置菜单没有入口；选择器、倒计时和操作状态都只在这个侧边栏页面里。

> **平台实测范围**：开发与当前自动化测试在 Windows 环境运行。插件尚未在 **macOS 和 Linux** 上实机测试，**不保证这些平台上的功能完全正常**。测试使用命令替身和结构冒烟检查，没有实际执行关机、重启或注销，也不替代真机和浏览器验收。

## 入口和注册

侧边栏行用 `sidebar.panellist`，id 为 `shutdown`，标签为「电源与会话」（电源图标）；它打开 `main` 中 key 同为 `shutdown` 的页面。不再注册 `settings.section`。页面包含操作选择器：当前操作在操作按钮、倒计时提示、计划说明和操作状态里保持一致。

## 功能

三种操作共用同一套触发方式：**立即倒计时、延时（相对时间）、定时（一个时刻）以及下一个任务结束后**。未到触发时间可取消；倒计时期间可取消。切换操作仅在没有待执行计划时可用，否则需先取消。

| 操作 | 立即/延时/定时 | 倒计时归属 | 取消方式 |
| --- | --- | --- | --- |
| 关机 | `shutdown /s /t N`（Windows），`shutdown -h +N`（Linux/macOS） | 操作系统 | `shutdown /a`（Windows）、`shutdown -c`（Linux）、`killall shutdown`（macOS） |
| 重启 | `shutdown /r /t N`（Windows），`shutdown -r +N`（Linux/macOS） | 操作系统 | `shutdown /a`（Windows）、`shutdown -c`（Linux）、`killall shutdown`（macOS） |
| 注销登录 | Windows `shutdown /l`；macOS `osascript -e 'tell application "loginwindow" to «event aevtrlgo»'`；Linux `loginctl terminate-user <当前用户>` | 插件进程 | 仅到点前可取消；到点后不再提供取消 |

倒计时到点后都不再弹确认。关机、重启的倒计时由系统负责，DSH 退出不影响它；macOS 的 `shutdown` 通常需要 root 权限，插件不自动提权，权限不足会报告命令失败。注销的倒计时由插件维护，DSH 主机退出会取消它；到点执行注销时页面显示执行中并禁用编辑。任务结束后触发对三种操作同样可用：需要先看到任务运行再结束、且没有其他运行中的任务；触发倒计时期间再来新任务会取消此次任务结束触发。

「操作状态」对三种操作使用同一套结构：标题、当前操作、计划或倒计时状态、最近事件。空闲时都显示「当前没有计划中的操作。」；倒计时期间都显示倒计时、到点自动执行提示、触发来源和计时已开始的提示。注销倒计时由插件维护的差异写在注销操作卡片里；其取消命令仍不显示。

## 安全演练

开启「安全演练」后，命令只记录不执行。切换此开关会先尝试取消待执行的计划；如果 OS 取消失败，会报告错误、保持演练开关原值并保留实际的待处理状态，不把界面说成安全。注销倒计时在插件内，切换演练开关只清除它，不调用外部命令。页面底部显示当前操作的真实命令；注销不显示取消命令。

## 配置（`cordis.patch.yml`）

```yaml
- insert:
    - id: dsh-shutdown-scheduler
      name: dsh-shutdown-scheduler
      config:
        graceSeconds: 180      # OS 关机/重启延时与注销倒计时共用，单位秒
        dryRun: false
        startBinary: ''        # 关机（start* 是为兼容既有配置保留的名字）
        cancelBinary: ''       # 关机/重启的取消命令；空用 shutdown
        startArgs: null
        cancelArgs: null
        restartBinary: ''
        restartArgs: null
        logoutBinary: ''
        logoutArgs: null
        comment: 'DeepSeek Harness scheduled shutdown or restart. Run "shutdown /a" to cancel.'
```

`*Args: null` 用平台默认，`*Binary: ''` 用默认可执行文件。为非 Windows 平台自定义注销时，`logoutArgs` 直接是传给可执行文件的 argv（不经 shell）；如需提权或自定义命令，请同时设置 `logoutBinary`/`logoutArgs`。macOS/Linux 的系统关机命令通常需要相应特权，插件不自动提权；macOS 的 `shutdown` 通常需 root，`killall shutdown` 也受权限限制。Linux 的 `loginctl` 依赖 systemd-logind，可能需要 polkit 授权（非交互环境可能失败）；未登录账户或非 systemd 环境需用覆盖项。

## HTTP 接口

仍只有 POST 的 `/dsh-shutdown/api`：拒绝 `Sec-Fetch-Site: cross-site`，Origin 的 host:port 必须与 Host 一致（缺 Origin 的非浏览器客户端仍可用）。请求 `{method, payload}`，响应 `{ok, value|error}`。`arm`、`schedule` 可附带 `action`，否则使用当前选择；`setAction` 接受 `{action}`。动作校验同时覆盖初始状态，计划到点时也按当前操作执行。主机侧把会下发、取消或重排命令的请求与定时器、任务事件串行化，避免并发重复下发；执行注销命令期间拒绝取消或替换。取消失败保留原计划并拒绝重排或替换。请求处理不调用原型链方法。

```js
fetch('/dsh-shutdown/api', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ method: 'setAction', payload: { action: 'restart' } }),
})
```

## 测试与本地验证

`npm test` 运行 `node --test test/host.test.mjs test/client.test.mjs`（当前 23 项）：

- `test/host.test.mjs` 在 fake Cordis 上下文里挂载真实主机模块，通过路由模拟三个平台，并验证所有命令选择。**任何真实执行路径**均把 `startBinary`、`restartBinary`、`logoutBinary`、`cancelBinary` 覆盖为 Node 可执行文件；测试仅运行 `node -e "...process.exit(...)"` 替身，从不调用 `shutdown`、`osascript` 或 `loginctl`。验证取消失败、注销延时到点、执行中拒绝取消/替换、并发请求串行、定时与任务结束切换以及演练模式。
- `test/client.test.mjs` 用 VM 中调用真实 `client.js` 模块工厂的 React 结构冒烟脚本，检查只注册 `main` 与 `sidebar.panellist`、侧边栏标签「电源与会话」、三种操作的文案及统一的操作状态结构、禁用状态、本地化键与占位符，以及点击控件发出的请求载荷。这个 fake React 不执行 effect、不触发重渲染，也不替代真实浏览器主题/布局目视验收。

测试全部在插件自己的 `test/` 下，不依赖工作区外的脚本。验证仅覆盖替身和结构渲染；本机没有安装新的构建产物，也没有安装到 profile，不会影响正在运行的 DSH 或触发真实关机/重启/注销。需要在真实页面使用时，把更新后的插件重新安装到 profile 并重启 DSH 主机；浏览器端刷新页面。安装与运行所涉及的 profile 文件不属于本次改动范围。
