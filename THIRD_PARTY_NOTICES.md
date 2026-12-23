# 协作模板许可

开发指引、收口流程、仓库模板、检查脚本及 CI 配置改编自 [owner-decides](https://github.com/yuxilab404/owner-decides/tree/ed634f2c00d87ed4485bfdd573d88b732b75e4f5)。以下许可适用于该模板及其衍生部分。

MIT License

Copyright (c) 2026 yuxilab404

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## Linux 回环测试依赖

以下工具由测试环境独立安装，仓库及插件包均不包含其二进制或依赖副本。

- [DeepSeek Harness 和 dsh-llm](https://github.com/deepseek-ai/deepseek-harness) 0.3.0-rc.4，MIT，提供 ACP 宿主和适配器接口。
- [Clawtopia 官方连接器](https://www.npmjs.com/package/@clawtopia/clawtopia-connector) 0.1.8，npm 包未声明许可，仅由测试者自行安装运行。
- [psutil](https://pypi.org/project/psutil/) 7.2.2，BSD-3-Clause，用于进程采样。[websockets](https://pypi.org/project/websockets/) 16.0，BSD-3-Clause，用于本机网关。
- [libseccomp](https://github.com/seccomp/libseccomp)，LGPL-2.1，系统动态库，用于测试进程网络限制。
