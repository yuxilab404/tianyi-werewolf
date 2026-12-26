import sys
from pathlib import Path
import unittest
from unittest.mock import patch

with patch.object(sys, 'path', [str(Path(__file__).resolve().parents[1] / 'linux'), *sys.path]):
    import darwin


class LaunchTest(unittest.TestCase):
    @patch('darwin.subprocess.check_output')
    def test_service(self, query):
        name = darwin.label('42')
        query.return_value = f'PID\tStatus\tLabel\n7\t0\t{name}1\n'
        self.assertIsNone(darwin.job_pid(name))
        query.return_value += f'-\t0\t{name}\n'
        self.assertEqual(darwin.job_pid(name), 0)
        query.return_value = f'18\t0\t{name}\n'
        self.assertEqual(darwin.job_pid(name), 18)
        query.return_value = ''
        with self.assertRaises(ValueError):
            darwin.job_pid(name)
        with self.assertRaises(ValueError):
            darwin.label('../42')

    def test_pid_and_socket(self):
        player = darwin.DarwinSeat('42')
        with patch.object(darwin, 'job_pid', return_value=18), patch.object(
                player, 'check_pid', return_value=18), patch.object(darwin, 'established') as tcp:
            tcp.return_value = False
            self.assertFalse(player.online())
            tcp.return_value = True
            self.assertTrue(player.online())
