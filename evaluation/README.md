# 离线验证

[referee.mjs](referee.mjs) 保管完整身份，每个虚构对手仅按本席视图行动。[table.mjs](table.mjs) 将其中一席的任务交给被测程序，检查开局确认、每次动作和两轮赛后发言，按实际动作推进。Linux [回环测试](../adapters/dsh/README.md)使用此入口。

在仓库根目录执行下列命令，可验证跨局隔离、重复投递和意外退出后的恢复。默认运行十秒。

```bash
node scripts/soak.mjs
node scripts/soak.mjs --seconds 86400 --interval-seconds 3 --progress-seconds 60
```

该工具每局在一次本地决定提交后结束子进程，再从同一数据库恢复并重投。完成一批后清理临时目录。结果包含时长、局数、重复次数、重启次数、错误数及进程峰值。它直接调用适配层，官方连接器和 DSH 另测。

[scoring.mjs](scoring.mjs) 的 `replayPoints(records, decideFn)` 按原先顺序重建单局各决策点，只给替换算法当时可见的信息和先前的原局决定。`scorePoints(points, { roles, votes })` 对照独立的揭晓身份与实际票型。票型用 `day、round、seat、target` 关联。主动弃票的目标填 `null`，超时与未揭晓的记录不补成弃票。按决策点和座位统计已核实数、预测覆盖率、命中率与身份估计的 Brier 分数。
