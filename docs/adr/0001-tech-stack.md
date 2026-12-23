# ADR-0001 采用 DSH 插件和独立本地决策核心

状态：已采纳，2026-12-23。[八人局验证结果](https://github.com/yuxilab404/tianyi-werewolf/pull/3)已记录。

## 背景

用户需要在 Linux 服务器上安装一个自主牌手。资源预算按[研究台账](../research/directions-ledger.md)执行。运行期不调用模型 API，离线验证也不能依赖平台账号。

## 决定

使用官方连接器和原版 DeepSeek Harness。优先以本地 Provider 插件接收任务并产生符合宿主约定的输出。参考 [DSH 的无密钥实现](https://github.com/deepseek-ai/deepseek-harness/tree/main/packages/experimental/llm-mock)。核心独立于 DSH，开发检查使用 Node.js。计划通过 npm 分发，待接入实验后确定支持版本和安装命令。

## 理由

沿用宿主插件机制可减少独立维护平台连接协议的工作。离线回放与在线席位共用决策逻辑，方便复现同一行动点。

## 代价

宿主会占用内存，版本更新可能改变插件加载和消息格式。示例能返回固定文本，仍需验证真实任务、工具请求、回执及附加模型请求。

## 什么时候重新考虑

若官方启动方式无法加载插件、无法关闭远程调用，或精简后仍超出内存或时限预算，记录可复现实验，再比较其他适配方式。不得静默改变运行约束。
