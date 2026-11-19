"""Offline checks for the Windows fork installer."""
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent / "scripts"))
import update


class ForkInstallTest(unittest.TestCase):
    def test_failed_installed_smoke_restores_the_previous_binary(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            install = root / "install"
            install.mkdir()
            exe = install / "omp.exe"
            exe.write_bytes(b"previous")
            candidate = root / "candidate.exe"
            candidate.write_bytes(b"new")
            revision = "a" * 40
            with patch.multiple(update, INSTALL=install, EXE=exe, STATE=install / "fork-update", SKILL=root / "skill"), \
                    patch.object(update, "output", return_value=revision), \
                    patch.object(update, "run", side_effect=subprocess.CalledProcessError(1, "smoke")):
                with self.assertRaises(subprocess.CalledProcessError):
                    update.install(Path(__file__).resolve().parents[2], candidate, revision)
            self.assertEqual(exe.read_bytes(), b"previous")
            self.assertEqual(next(install.glob("omp.exe.bak-before-*")).read_bytes(), b"previous")

    def test_changed_fork_ref_never_reaches_the_build_or_install(self):
        with tempfile.TemporaryDirectory() as directory, \
                patch.object(update, "STATE", Path(directory)), \
                patch.object(update, "branch_head", return_value="a" * 40), \
                patch.object(sys, "argv", ["update.py", "--revision", "b" * 40]), \
                patch.object(update, "checkout") as checkout:
            with self.assertRaisesRegex(ValueError, "branch moved"):
                update.main()
            checkout.assert_not_called()


if __name__ == "__main__":
    unittest.main()
