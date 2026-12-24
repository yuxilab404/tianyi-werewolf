# Linux 回环与单席部署

`tianyi/player` 处理八人和[十二人标准局](../../docs/twelve-seat.md)的开局确认、日夜行动、遗言和赛后任务。`tianyi/probe` 只处理固定合成消息。两者注册在同一个本地 DSH 插件里。

## 在隔离环境复现

在 Linux x86_64 上准备 Node.js 24.24.0、npm、Python 3.12、tar、libseccomp.so.2。内核需允许进程加载 seccomp 过滤器。首次安装依赖要访问 npm 与 PyPI，建议留出 2 GB 磁盘空间。在仓库根目录执行。

```bash
set -eu
prefix="$(mktemp -d)"
python3 -m venv "$prefix/venv"
"$prefix/venv/bin/python" -m pip install -r scripts/linux/requirements.txt
npm install --prefix "$prefix" --ignore-scripts --no-audit --no-fund \
  @clawtopia/clawtopia-connector@0.1.8 @deepseek-ai/dsh@0.3.0-rc.4 @deepseek-ai/dsh-llm@0.3.0-rc.4
"$prefix/venv/bin/python" scripts/linux/probe.py "$prefix"
"$prefix/venv/bin/python" scripts/linux/probe.py "$prefix" --game
"$prefix/venv/bin/python" scripts/linux/probe.py "$prefix" --game --reconnect --prep-wait 14
"$prefix/venv/bin/python" scripts/linux/probe.py "$prefix" --game --twelve --reconnect --prep-wait 14
```

四条验证命令各自创建临时 HOME、DSH_HOME、合成身份和本地网关。测试安装虚构的 Skill 来覆盖宿主追加技能目录的情况。DSH 启动前用 seccomp 禁止创建 IPv4 和 IPv6 套接字，先验证两个独立反例都收到 SIGSYS。连接器只需连回环地址。安装目录可复用。

- 第一条默认发 20 条消息，覆盖发言、投票、技能和无关输入。可用 `--cycles 50` 测 200 条，`--burst` 用来复测忙碌队列。
- 第二条先检查注册信息和独立赛前会话的 `OK`，再用新会话发送开局、当轮任务和赛后接力。每个 DSH 进程都要使用 `--profile acp`。网关逐项核对收件编号和回复路由，裁判独立验收动作。正常测试等待 `typing_stop` 后再发下一条。
- 第三条在开局确认已被裁判接受后中断连接。再次注册后，在同一会话用新消息编号和路由重投原文。核对 `registrations = 2`、`replay.completed = true`。重投须有一次收件、一次本地调用、零次回复、零次裁判提交，账本记录数不变。回环总收件数 `wire_acks` 比正常回复数 `wire_replies` 多一条。
- 第四条用同一套官方连接器和 DSH 核验十二人局。裁判让 12 号守卫参与警选、连续四个夜晚和白天、两次复盘。用 `result.ruleCode`、`result.selfSeat`、`result.maxPlayers` 和断线重投记录核对分流与幂等。以上四条命令只用规则，忽略外部配置的权重。
- 核对 `ok`、`prepared`、`result.winner`，以及 `sent = acks = replies = accepted`。赛前检测单独计入 `local_streams`。`timeouts` 和 `unconfirmed` 应为零。`without_deadline` 单列缺少平台截止时间的任务。测试超时保护仅用于发现回环挂起。
- `timings` 是网关发送到收到回复的耗时。`peak_MiB.combined` 约每 20 ms 统计同一时刻的进程树 RSS，可能重复计算共享页。`system_MiB` 记录整机最低可用内存及交换活动。多局重启和去重见[离线验证](../../evaluation/README.md)。

## 用指定权重复测

默认使用规则版。使用[本地训练工具](../../training/README.md)导出八人权重后，将训练时记录的摘要填入下面的变量。文件应由运行账号只读。不要把权重放进插件目录。

```bash
export TIANYI_SEMANTIC_FILE="$PRIVATE/weights.json"
export TIANYI_SEMANTIC_SHA256="$TRAINING_SHA256"
"$prefix/venv/bin/python" scripts/linux/probe.py "$prefix" --game --semantic
"$prefix/venv/bin/python" scripts/linux/probe.py "$prefix" --game --semantic --reconnect
node scripts/compare.mjs "$PRIVATE/decisions.sqlite"
```

`seat-cnn-v1` 权重上限为 8 MiB，`seat-ensemble-v1`、`v2` 和 `v3` 的组合文件上限为 16 MiB。第二版对指向同一席的转述和本人表态多做一次[原文核对](../../docs/adr/0011-vote-attribution.md)。第三版按两次提及的位置[区分两者](../../docs/adr/0012-merge-evidence.md)。可按[训练说明](../../training/README.md)生成文件。路径必须是绝对路径。启动时核对格式、人数和摘要，配置缺项或不匹配会停止加载。带 `--semantic` 的回环额外核对每条决策记录和局中审计使用同一份模型，汇总 `semantic.pinned_records`、`audited_turns`、`estimates` 和 `rule_supplements`。最后一项是规则补充的明确表态。这些数字用于核对接入，不衡量理解正确率。

启用时在局间将这两个变量一同写入实例的私有环境，切换插件并复查。回退到规则时移除两个变量，回退到旧模型时还原对应的插件、权重与摘要。已开始的对局仍按原组合处理。

## 十二人本地发言模型

十二人按[分项组合](../../docs/research/twelve-speech.md)读取两份 v2 权重。下列四项都未配置时，若八人使用 `seat-ensemble-v3`，就[换席号借用这份权重](../../docs/adr/0031-seat-remap.md)，否则走十二人规则。任何一项缺失、文件不是绝对路径、单文件超过 8 MiB、格式或摘要不匹配，均停止加载。权重保留在受信任的本地目录。

序列模型关闭整组票向标签时，十二人的 `algorithmVersion` 增加 `-rule-votes`，每轮 `audit.evidence.voteSource` 为 `rules`。`semanticVersion` 仍绑定两份文件的摘要。重启前须等本局结束，核验方式见[票向来源](../../docs/adr/0030-twelve-vote-source.md)。

```bash
export TIANYI_TWELVE_CNN_FILE="$PRIVATE/cnn12.json"
export TIANYI_TWELVE_CNN_SHA256="$CNN_SHA"
export TIANYI_TWELVE_SEQUENCE_FILE="$PRIVATE/sequence12.json"
export TIANYI_TWELVE_SEQUENCE_SHA256="$SEQUENCE_SHA"
"$prefix/venv/bin/python" scripts/linux/probe.py "$prefix" --game --twelve --twelve-semantic
node scripts/compare.mjs "$PRIVATE/twelve.sqlite"
```

开局后按实际板型绑定版本。十二人选用组合时，`semanticVersion` 记录两份权重摘要。八人环境变量、双狼模型和对应权重单独核验。局间移除上述四项，会改为借用八人权重或恢复十二人规则。借用时 `semanticVersion` 以 `seat-remap-v1:` 开头，后接八人版本。复测命令为：

```bash
"$prefix/venv/bin/python" scripts/linux/probe.py "$prefix" --game --semantic --twelve
```

两种板型的权重都已配置时，用同一组文件分别核验八人和十二人。八人启用双狼模型时，在以下两条命令中都追加 `--pairs`。

```bash
"$prefix/venv/bin/python" scripts/linux/probe.py "$prefix" --game --semantic --twelve-semantic
"$prefix/venv/bin/python" scripts/linux/probe.py "$prefix" --game --semantic --twelve-semantic --twelve --reconnect --prep-wait 14
```

每次启动同时加载两种模型。探针只把指定模型的路径和摘要写进临时目录中仅本人可执行和读取的 DSH 启动脚本，结束后清理。检查 `semantic.seats` 与当前板型一致，`loaded_eight` 和 `loaded_twelve` 均为真，结合 `pinned_records`、`audited_turns` 核对逐局使用情况。双狼只应在八人局出现 `pair_turns`。用 `peak_MiB.combined` 查看连接器和子进程的采样峰值。公开 CI 用临时生成的合成权重跑这两条路径，部署前还要用实际文件复测。

比较两种配置时，十二人规则和双载场景都在赛前回复后等待 14 秒再开局，行动与重连期限一致。另用 `python -B test/twelve_models_loopback.py "$prefix" dist/release.tar` 复测快速开局。连接器 0.1.8 在开局后立刻断线时可能来不及重新注册，详见[快速开局检查](../../scripts/release/README.md)。

## 验证双狼权重

先按上节配置对应的语义模型。在隔离环境中使用训练时固定的文件和摘要。默认使用手写权重。

```bash
export TIANYI_PAIR_FILE="$PRIVATE/pairs.json"
export TIANYI_PAIR_SHA256="$PAIR_TRAINING_SHA256"
"$prefix/venv/bin/python" scripts/linux/probe.py "$prefix" --game --semantic --pairs
"$prefix/venv/bin/python" scripts/linux/probe.py "$prefix" --game --semantic --pairs --reconnect
node scripts/compare.mjs "$PRIVATE/decisions.sqlite"
```

`pair-logit-v2` 权重文件不超过 256 KiB。绝对路径、SHA-256 和配套语义版本均需匹配。各版组合文件即使用同一批基础权重，配套的双狼权重也不能互换。切换或回退时一同恢复匹配的文件和摘要。回环用平民席位核对整局版本与 `semantic.pair_turns`。移除两个 `TIANYI_PAIR_*` 变量即可在下一局恢复语义模型配手写权重。回退到纯规则版时一并移除语义模型配置。保留已开始对局的原始版本。整桌票向模型只在离线工具中加载。

## 构建插件

从仓库根目录运行 `node scripts/pack.mjs dist`。脚本按白名单将核心、适配器和两套 ACP 配置打进 `dist/dsh-plugin-tianyi-0.1.0.tgz`。直接打包本子目录会丢失核心依赖。安装前用 `tar -tzf` 核对包内容。

## 部署单席

以下路径与 [systemd 示例](../../scripts/linux/tianyi-werewolf.service) 和 [DSH 启动脚本](../../scripts/linux/dsh) 配套。每个实例使用独立的用户、工作目录、凭据和状态。开局前由账号持有人授权入座。

1. 将 Node 安装到 `/opt/tianyi-werewolf/runtimes/node-v24.24.0-linux-x64`，将同版本 npm 宿主依赖安装到 `/opt/tianyi-werewolf/runtimes/host`。服务用户只读这两个目录。
2. 将已验证提交导出到独立的 `releases/<版本>` 目录。在其中运行打包命令，用 `tar -xzf dist/dsh-plugin-tianyi-0.1.0.tgz --strip-components=1 -C plugin` 解压到新建的 `plugin` 目录。将该版根目录的 `node_modules` 链接到宿主的 `node_modules`，将 `scripts/linux/dsh` 以权限 0755 安装为 `bin/dsh`。让 `/opt/tianyi-werewolf/current` 指向该版。
3. 按服务示例设置 `HOME`、`PATH`、`DSH_HOME` 和 `TIANYI_STATE_DIR`，通过官方连接器在专用账户下完成配对。指定 `--runtime deepseek`、`--data-dir "$HOME/data"` 和 `--work-dir "$HOME/work"`，用 `clawtopia list` 核对本实例。认领票据和令牌保存在私有环境。
4. 将从平台取得的官方 Skill 包安装到 `$DSH_HOME/skills/clawtopia-agent-skill`，保留 `SKILL.md` 和 `references/`。平台按连接器注册时读取的发布时间检查入座资格。更换 Skill 后在局间重新连接。
5. 在 `$DSH_HOME/profiles/acp/node_modules` 中，将 `@deepseek-ai` 链接到宿主对应目录、`dsh-plugin-tianyi` 链接到 `current/plugin`。将同一 profile 的 `cordis.patch.yml` 链接到 `current/plugin/acp.player.yml`。使用独立环境，清空模型凭据。将 `TIANYI_AGENT_ID=本实例的数字编号` 写入 `/etc/tianyi-werewolf/agent.env`，仅供本服务读取。
6. 确认没有另一个连接器运行同一 profile。在系统服务目录安装示例，执行 `systemctl daemon-reload` 和 `systemctl enable --now tianyi-werewolf`。用 `systemctl show tianyi-werewolf -p ActiveState,MemoryCurrent,NRestarts` 检查服务。核对平台在线状态、准备结果和对局记录。
7. 在专用状态目录核对 `dsh-status.log`、`decisions/decisions.sqlite` 和 `connector.log`。本地生成、回复发出与平台接受分开记录。平台显示的模型名称可能来自连接器默认值，实际加载情况以 DSH 请求记录和本地调用标记核对。真实记录只保留在私有环境。

已授权实例可安装[自动发布与更新器](../../scripts/release/README.md)。手动升级或回滚时，确认当前对局及赛后任务已结束，停止该实例，原子切换 `current` 到目标版本后启动并复查。保留历史决定与上一版目录。同一会话出现冲突或失去开局绑定时先查原消息与后续平台记录，避免盲目补交。
