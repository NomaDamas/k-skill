import importlib.util
import os
import pathlib
import subprocess
import tempfile
import unittest
from unittest import mock


ROOT = pathlib.Path(__file__).resolve().parents[1]
MODULE_PATH = ROOT / "flight-ticket-search" / "scripts" / "flight_ticket_search.py"
spec = importlib.util.spec_from_file_location("flight_ticket_search", MODULE_PATH)
flight_ticket_search = importlib.util.module_from_spec(spec)
assert spec.loader is not None
spec.loader.exec_module(flight_ticket_search)


class VenvPythonPathTest(unittest.TestCase):
    def test_uses_scripts_python_exe_on_windows(self):
        with mock.patch.object(flight_ticket_search, "IS_WINDOWS", True):
            path = flight_ticket_search.venv_python_path()
        self.assertEqual(path, flight_ticket_search.VENV_DIR / "Scripts" / "python.exe")

    def test_uses_bin_python_on_posix(self):
        with mock.patch.object(flight_ticket_search, "IS_WINDOWS", False):
            path = flight_ticket_search.venv_python_path()
        self.assertEqual(path, flight_ticket_search.VENV_DIR / "bin" / "python")


class RuntimeRequirementsTest(unittest.TestCase):
    def test_pins_primp_compatible_with_fast_flights_impersonate_profile(self):
        # fast-flights 2.2 calls primp.Client(impersonate="chrome_126"), which newer primp rejects.
        self.assertIn("fast-flights==2.2", flight_ticket_search.RUNTIME_REQUIREMENTS)
        self.assertIn(
            f"primp=={flight_ticket_search.PINNED_PRIMP_VERSION}",
            flight_ticket_search.RUNTIME_REQUIREMENTS,
        )


class EnsureRuntimeReexecTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.NamedTemporaryFile(delete=False)
        tmp.close()
        self.fake_python = pathlib.Path(tmp.name)
        self.addCleanup(self.fake_python.unlink)
        env = {k: v for k, v in os.environ.items() if k not in ("FLIGHT_TICKET_SEARCH_BOOTSTRAPPED", "PYTHONIOENCODING")}
        patcher = mock.patch.dict(os.environ, env, clear=True)
        patcher.start()
        self.addCleanup(patcher.stop)

    def runtime_ready(self, child_returncode=0):
        """subprocess.run: first call is the runtime check (ok), later calls are the re-exec child."""
        results = [subprocess.CompletedProcess([], 0), subprocess.CompletedProcess([], child_returncode)]
        return mock.patch.object(flight_ticket_search.subprocess, "run", side_effect=results)

    def test_windows_runs_child_and_propagates_exit_code(self):
        with mock.patch.object(flight_ticket_search, "IS_WINDOWS", True), \
             mock.patch.object(flight_ticket_search, "venv_python_path", return_value=self.fake_python), \
             self.runtime_ready(child_returncode=3) as run, \
             mock.patch.object(flight_ticket_search.os, "execve") as execve:
            with self.assertRaises(SystemExit) as ctx:
                flight_ticket_search.ensure_runtime()

        self.assertEqual(ctx.exception.code, 3)
        execve.assert_not_called()
        child_env = run.call_args_list[-1].kwargs["env"]
        self.assertEqual(child_env["FLIGHT_TICKET_SEARCH_BOOTSTRAPPED"], "1")
        self.assertEqual(child_env["PYTHONIOENCODING"], "utf-8")

    def test_posix_keeps_execve(self):
        with mock.patch.object(flight_ticket_search, "IS_WINDOWS", False), \
             mock.patch.object(flight_ticket_search, "venv_python_path", return_value=self.fake_python), \
             self.runtime_ready(), \
             mock.patch.object(flight_ticket_search.os, "execve") as execve:
            flight_ticket_search.ensure_runtime()

        execve.assert_called_once()
        exec_path, argv, env = execve.call_args.args
        self.assertEqual(exec_path, str(self.fake_python))
        self.assertEqual(argv[0], str(self.fake_python))
        self.assertEqual(env["FLIGHT_TICKET_SEARCH_BOOTSTRAPPED"], "1")

    def test_keeps_user_supplied_pythonioencoding(self):
        os.environ["PYTHONIOENCODING"] = "cp949"
        with mock.patch.object(flight_ticket_search, "IS_WINDOWS", False), \
             mock.patch.object(flight_ticket_search, "venv_python_path", return_value=self.fake_python), \
             self.runtime_ready(), \
             mock.patch.object(flight_ticket_search.os, "execve") as execve:
            flight_ticket_search.ensure_runtime()

        self.assertEqual(execve.call_args.args[2]["PYTHONIOENCODING"], "cp949")


if __name__ == "__main__":
    unittest.main()
