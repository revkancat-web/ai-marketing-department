"""Runs the test suite with the standard library runner. No extra packages, no network.

Usage (from apps/morning-marketing-intelligence):  .venv\\Scripts\\python.exe scripts\\run_tests.py
"""
import sys
import unittest
from pathlib import Path

APP_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(APP_DIR))

if __name__ == "__main__":
    suite = unittest.defaultTestLoader.discover(str(APP_DIR / "tests"), top_level_dir=str(APP_DIR))
    result = unittest.TextTestRunner(verbosity=2).run(suite)
    sys.exit(0 if result.wasSuccessful() else 1)
