"""Run a command and sample its process tree. Memory limits are opt-in."""
import os
import subprocess
import sys

import psutil


def run(args, **kwargs):
    proc = subprocess.Popen(args, **kwargs)
    root = psutil.Process(proc.pid)
    peak = 0
    reserve = psutil.virtual_memory().available
    enforce = os.environ.get("HARNESS_ENFORCE_RAM_LIMITS") == "1"
    try:
        while proc.poll() is None:
            try:
                children = root.children(recursive=True)
                rss = 0
                for process in [root, *children]:
                    try:
                        rss += process.memory_info().rss
                    except psutil.NoSuchProcess:
                        pass
                free = psutil.virtual_memory().available
                peak = max(peak, rss)
                reserve = min(reserve, free)
                if enforce and (rss >= 8 * 1024**3 or free < 8 * 1024**3):
                    for child in reversed(children):
                        try:
                            child.kill()
                        except psutil.NoSuchProcess:
                            pass
                    proc.kill()
                    raise RuntimeError("Stopped at the configured RAM limit")
            except psutil.NoSuchProcess:
                pass
            try:
                proc.wait(timeout=0.35)
            except subprocess.TimeoutExpired:
                pass
    finally:
        print(f"{os.path.basename(args[0])} peak {peak // 2**20} MiB, minimum available {reserve // 2**20} MiB", flush=True)
    if proc.returncode:
        raise subprocess.CalledProcessError(proc.returncode, args)


if __name__ == "__main__":
    run(sys.argv[1:])
