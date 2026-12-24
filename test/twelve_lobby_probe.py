"""在内存中交付消息，使用真正的本地插件、裁判子进程和合成对局账本。"""
import asyncio
from collections import deque
from contextlib import nullcontext
import json
import os
from pathlib import Path
import shutil
import sys
from tempfile import TemporaryDirectory
import time
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts/linux"))
from game import AGENT_ID, GameProbe, PREP_SESSION


class LocalConnector:
    """用合成回执代替官方连接器。重连后仅保留同一局账本。"""

    def __init__(self, env):
        self.env = env
        self.frames = deque([dict(type="register", metadata=dict(skill_released_at_ms=1700000000000))])

    async def recv(self):
        return json.dumps(self.frames.popleft())

    def __aiter__(self):
        return self

    async def __anext__(self):
        if not self.frames:
            await asyncio.Future()  # 等待探针自己的静默期结束。
        return await self.recv()

    async def send(self, data):
        packet = json.loads(data)
        if packet["type"] == "register_ack":
            return
        self.frames.append(dict(type="delivery_ack", msg_id=packet["msg_id"], server_seq=packet["server_seq"]))
        session, route = packet["session_key"], packet["reply_ctx"]
        answer = "OK"
        if session != PREP_SESSION:
            task = dict(directory=self.env["TIANYI_STATE_DIR"], sessionId=session,
                        agentId=AGENT_ID, text=packet["content"])
            player = await asyncio.create_subprocess_exec(
                "node", "--disable-warning=ExperimentalWarning", "--input-type=module", "-e",
                "import { readFileSync } from 'node:fs';"
                "import { playTask } from './adapters/dsh/player.mjs';"
                "console.log(JSON.stringify(playTask(JSON.parse(readFileSync(0, 'utf8')))));",
                cwd=ROOT, env=self.env, stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE)
            output, _ = await player.communicate(json.dumps(task).encode())
            if player.returncode:
                raise RuntimeError("合成任务处理失败")
            action = json.loads(output)
            answer = json.dumps(action) if action else None
            with (Path(self.env["HOME"]) / "stderr").open("a", encoding="utf-8") as log:
                log.write("tianyi:local-stream\n")
        if answer:
            self.frames.append(dict(type="reply", session_key=session, reply_ctx=route, content=answer))
        self.frames.append(dict(type="typing_stop", reply_ctx=route))


async def stop_windows_table(proc):
    # Windows 无 Linux 进程组。该测试只启动一个无子进程的 Node 裁判。
    if proc.returncode is None:
        proc.kill()
    await proc.communicate()


class TwelveProbe(unittest.IsolatedAsyncioTestCase):
    async def exchange(self, probe):
        with TemporaryDirectory() as temp:
            env = dict(PATH=str(Path(shutil.which("node")).parent), HOME=temp,
                       TIANYI_STATE_DIR=str(Path(temp) / "state"))
            if os.name == "nt":
                env["SystemRoot"] = os.environ["SystemRoot"]
            probe.connector_started_at = time.monotonic()

            async def reconnect(_):
                return LocalConnector(env)

            cleanup = patch("game.stop_process", stop_windows_table) if os.name == "nt" else nullcontext()
            with cleanup:
                await probe.exchange(LocalConnector(env), ROOT, env, reconnect)
            return probe.report()

    async def test_default_still_drives_eight_seats(self):
        report = await self.exchange(GameProbe())
        self.assertEqual(report["result"]["seats"], 8)
        self.assertEqual(report["replies"], report["accepted"])

    async def test_replay_reaches_local_player_once_without_a_second_submission(self):
        report = await self.exchange(GameProbe(reconnect=True, twelve=True))
        self.assertTrue(report["replay"]["completed"])
        self.assertEqual(report["result"]["seats"], 12)
        self.assertEqual(report["wire_acks"], report["accepted"] + 1)
        self.assertEqual(report["wire_replies"], report["accepted"])


if __name__ == "__main__":
    unittest.main()
