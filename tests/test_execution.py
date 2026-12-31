import os
import unittest
from unittest.mock import patch

from bigdata_project.core.execution import CandidateExecutionError, execute_candidate


INPUTS = [{"case_id": "case", "payload": {"text": "only input"}}]


class ExecutionTests(unittest.TestCase):
    def run_source(self, body, **kwargs):
        return execute_candidate("def run(inputs):\n" + "\n".join("    " + line for line in body.splitlines()), INPUTS, **kwargs)

    def test_raw_result(self):
        self.assertEqual(self.run_source("return [{'case_id': inputs[0]['case_id'], 'value': inputs[0]['payload']}]"), [{"case_id": "case", "value": {"text": "only input"}}])

    def test_host_network_process_isolation(self):
        source = '''import os, socket
checks = []
for path in ('/home/admin', '/proc/1/root', '/etc/passwd', '/runtime/lib/python3.13/site-packages/pip'):
    checks.append(os.path.exists(path))
try:
    socket.socket()
    checks.append(True)
except OSError:
    checks.append(False)
try:
    os.fork()
    checks.append(True)
except OSError:
    checks.append(False)
return [{'case_id': 'case', 'value': checks}]'''
        self.assertEqual(self.run_source(source)[0]["value"], [False] * 6)

    def test_timeout_output_and_memory(self):
        for source, opts in [("while True: pass", {"timeout_seconds": 1}), ("print('x' * 1100000)", {}), ("x = bytearray(1024 * 1024 * 500)", {"memory_mb": 128})]:
            with self.subTest(source=source), self.assertRaises(CandidateExecutionError):
                self.run_source(source, **opts)

    def test_invalid_and_forged_records(self):
        for value in ("{'score': 1}", "[{'case_id':'case','value':0,'score':1}]", "[{'case_id':'other','value':0}]"):
            with self.subTest(value=value), self.assertRaises(CandidateExecutionError):
                self.run_source("return " + value)

    def test_missing_boundary_fails_closed(self):
        with patch("bigdata_project.core.execution.shutil.which", return_value=None):
            with self.assertRaises(CandidateExecutionError):
                self.run_source("return []")

    def test_environment_cleared(self):
        with patch.dict(os.environ, {"SANDBOX_TEST_SECRET": "never-mounted"}):
            result = self.run_source("import os\nreturn [{'case_id': 'case', 'value': os.environ.get('SANDBOX_TEST_SECRET')}]")
        self.assertIsNone(result[0]["value"])

    def test_writable_storage_is_bounded(self):
        source = '''import errno, os
checks = []
for path in ('/storage-probe', '/dev/storage-probe', '/dev/pts/storage-probe'):
    try:
        with open(path, 'wb') as target:
            target.write(b'x')
        checks.append(False)
    except OSError as error:
        checks.append(error.errno in (errno.EROFS, errno.EACCES, errno.EPERM))
try:
    descriptor = os.memfd_create('storage-probe')
    os.close(descriptor)
    checks.append(False)
except OSError as error:
    checks.append(error.errno == errno.EPERM)
written = 0
blocked = False
for index in range(16):
    try:
        with open('/tmp/storage-' + str(index), 'wb') as target:
            written += target.write(b'x' * 524288)
    except OSError as error:
        blocked = error.errno == errno.ENOSPC
        break
checks.append(blocked and written <= 4194304)
return [{'case_id': 'case', 'value': checks}]'''
        self.assertEqual(self.run_source(source)[0]["value"], [True] * 5)

    def test_random_seed_is_applied(self):
        source = "import random\nreturn [{'case_id': 'case', 'value': random.random()}]"
        first = self.run_source(source, seed=41)
        self.assertEqual(first, self.run_source(source, seed=41))
        self.assertNotEqual(first, self.run_source(source, seed=42))
