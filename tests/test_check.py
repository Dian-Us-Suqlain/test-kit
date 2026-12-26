"""The kit's own tests: python3 -m unittest discover -s tests (checks.txt runs its classes side by side)"""
import os, pathlib, signal, subprocess, sys, tempfile, time, unittest
KIT = pathlib.Path(__file__).resolve().parent.parent
def git(d, *a): return subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@example.com", *a], cwd=d, check=True, capture_output=True, text=True).stdout

class Check(unittest.TestCase):
    def setUp(self):
        t = tempfile.TemporaryDirectory(); self.addCleanup(t.cleanup)
        self.d = pathlib.Path(t.name).resolve() / "app"; self.d.mkdir(); (self.d / "web").mkdir(); (self.d / "api").mkdir()
        self.logs = pathlib.Path(t.name) / "logs"; git(self.d, "init", "-qb", "main")
    def write(self, text): (self.d / "checks.txt").write_text(text)
    def commit(self, branch=None):
        git(self.d, "add", "-A"); git(self.d, "commit", "-qm", "x")
        if branch: git(self.d, "checkout", "-qb", branch)
    def check(self, *a, ci=False, cwd=None):
        env = {k: v for k, v in os.environ.items() if k not in ("CI", "GITHUB_STEP_SUMMARY")} | {"CHECK_LOGS": str(self.logs)} | ({"CI": "true"} if ci else {})
        r = subprocess.run([sys.executable, str(KIT / "bin/check"), *a], cwd=cwd or self.d, env=env, capture_output=True, text=True); return r.returncode, r.stdout + r.stderr
    TWO = "web:a | quick | web/* | web | echo hello\napi:b | quick | api/* | api | echo there\napi:slow | full | api/* | api | echo slow\n"

    def test_full_runs_everything(self):
        self.write(self.TWO); c, o = self.check("full"); self.assertEqual(c, 0, o); self.assertIn("3 passed, 0 failed", o); self.assertNotIn("hello", o)
    def test_quick_runs_only_what_changed(self):
        self.write(self.TWO); self.commit("work"); (self.d / "web/new.txt").write_text("x")
        c, o = self.check("quick"); self.assertEqual(c, 0); self.assertIn("web:a", o.split("\n")[0]); self.assertIn("1 passed", o); self.assertIn("Left for `check full`: api:b, api:slow", o)
    def test_quick_sees_committed_work_and_deep_folders(self):
        self.write(self.TWO); self.commit("work"); (self.d / "api/x/y").mkdir(parents=True); (self.d / "api/x/y/z.py").write_text("x"); self.commit()
        o = self.check("quick", cwd=self.d / "web")[1]; self.assertIn("PASS  api:b", o); self.assertNotIn("PASS  web:a", o)
    def test_quick_runs_all_when_packages_change(self):
        self.write(self.TWO); self.commit("work"); (self.d / "web/package-lock.json").write_text("{}"); self.assertIn("2 passed", self.check("quick")[1])
    def test_quick_with_nothing_changed(self):
        self.write(self.TWO); self.commit("work"); c, o = self.check("quick"); self.assertEqual(c, 0); self.assertIn("Nothing has changed", o)
    def test_quick_says_when_nothing_covers_a_change(self):
        self.write(self.TWO); self.commit("work"); (self.d / "notes.md").write_text("x"); self.assertIn("No quick check covers", self.check("quick")[1])
    def test_failure_shows_the_reason_and_fails(self):
        self.write("a | quick | * | . | for i in $(seq 500); do echo line $i; done; echo 'Error: the cause'; for i in $(seq 100); do echo more $i; done; exit 3\nb | quick | * | . | true\n")
        c, o = self.check("full"); self.assertEqual(c, 1); self.assertIn("Error: the cause", o); self.assertIn("1 passed, 1 failed", o); self.assertLess(len(o.splitlines()), 40)
    def test_a_failure_inside_a_pipe_counts(self):
        self.write("a | quick | * | . | false | cat\n"); self.assertEqual(self.check("full")[0], 1)
    def test_a_check_that_cannot_run_is_not_a_pass(self):
        self.write("a | quick | * | . | echo no database; exit 77\n"); c, o = self.check("full"); self.assertEqual(c, 0); self.assertIn("SKIP  a", o); self.assertIn("no database", o); self.assertIn("1 not run", o)
        self.assertEqual(self.check("full", ci=True)[0], 1)
    def test_checks_run_side_by_side_and_stages_wait(self):
        self.write("a | quick | * | . | sleep 1; touch a\nb | quick | * | . | sleep 1; touch b\n---\nc | quick | * | . | test -f a && test -f b\n")
        t = time.time(); c, o = self.check("full", "--jobs", "2"); self.assertEqual(c, 0, o); self.assertLess(time.time() - t, 1.9)
    def test_too_slow_is_stopped_with_its_children(self):
        self.write("a | quick | * | . | sleep 31.7 & sleep 31.7\n"); c, o = self.check("full", "--timeout", "1"); self.assertEqual(c, 1); self.assertIn("stopped after 1 s", o)
        self.assertEqual(subprocess.run(["pgrep", "-f", "sleep 31.7"], capture_output=True).stdout, b"")
    def test_left_over_servers_are_stopped(self):
        self.write("a | quick | * | . | sleep 32.9 & echo ok\n"); self.assertEqual(self.check("full")[0], 0); self.assertEqual(subprocess.run(["pgrep", "-f", "sleep 32.9"], capture_output=True).stdout, b"")
    def test_stopping_check_stops_its_checks(self):
        self.write("a | quick | * | . | sleep 33.3\n"); p = subprocess.Popen([sys.executable, str(KIT / "bin/check"), "full"], cwd=self.d, env=os.environ | {"CHECK_LOGS": str(self.logs)}, stdout=subprocess.DEVNULL)
        time.sleep(1); p.send_signal(signal.SIGTERM); p.wait(10); self.assertEqual(subprocess.run(["pgrep", "-f", "sleep 33.3"], capture_output=True).stdout, b"")
    def test_a_closed_window_stops_the_checks_too(self):
        self.write("a | quick | * | . | sleep 34.4\n"); p = subprocess.Popen([sys.executable, str(KIT / "bin/check"), "full"], cwd=self.d, env=os.environ | {"CHECK_LOGS": str(self.logs)}, stdout=subprocess.DEVNULL)
        time.sleep(1); p.send_signal(signal.SIGHUP); p.wait(10); self.assertEqual(subprocess.run(["pgrep", "-f", "sleep 34.4"], capture_output=True).stdout, b"")
    def test_two_runs_at_once_keep_their_own_logs(self):
        self.write("slow | full | * | . | sleep 2; echo the slow one; exit 1\nfast | quick | * | . | true\n"); p = subprocess.Popen([sys.executable, str(KIT / "bin/check"), "full", "--only", "slow"], cwd=self.d, env=os.environ | {"CHECK_LOGS": str(self.logs)}, stdout=subprocess.PIPE, text=True)
        time.sleep(0.7); self.assertEqual(self.check("full", "--only", "fast")[0], 0); o = p.communicate(timeout=10)[0]; self.assertIn("the slow one", o); self.assertIn("0 passed, 1 failed", o)
        self.check("full", "--only", "fast"); self.assertEqual(len(list(self.logs.iterdir())), 1)
    def test_a_check_can_have_its_own_minutes(self):
        self.write("a | full 40 | * | . | sleep 1.2\n"); self.assertEqual(self.check("full")[0], 0); self.assertIn("stopped after 1 s", self.check("full", "--timeout", "1")[1])
        self.write("a | full 0 | * | . | true\n"); self.assertEqual(self.check("full")[0], 2)
    def test_the_end_of_the_job_is_kept_free_to_say_what_hung(self):
        self.write("a | full 40 | * | . | sleep 35.5\n---\nb | full | * | . | true\n"); os.environ["CHECK_UNTIL"] = str(int(time.time()) + 3); self.addCleanup(os.environ.pop, "CHECK_UNTIL")
        c, o = self.check("full", ci=True); self.assertEqual(c, 1); self.assertRegex(o, r"FAIL  a .*stopped after [123] s"); self.assertRegex(o, "SKIP  b .*no time was left")
    def test_quick_sees_names_with_accents(self):
        self.write(self.TWO); self.commit("work"); (self.d / "web/café.ts").write_text("x"); self.assertIn("PASS  web:a", self.check("quick")[1])
    def test_failing_tests_are_named_before_noise(self):
        (self.d / "say.py").write_text("for i in range(60): print('AXES: New login failure', i)\nfor i in range(30): print(f'ERROR: test_{i} (shop.Tests)')\nfor i in range(60): print('File x, line', i)\nraise SystemExit(1)\n")
        self.write(f"a | quick | * | . | {sys.executable} say.py\n"); o = self.check("full")[1]; self.assertIn("ERROR: test_0 (", o); self.assertIn("5 more like these", o); self.assertNotIn("AXES", o)
    def test_only(self):
        self.write(self.TWO); self.assertIn("2 passed", self.check("full", "--only", "api")[1]); self.assertIn("1 passed", self.check("quick", "--only", "web:a")[1])
        c, o = self.check("full", "--only", "nope"); self.assertEqual(c, 2); self.assertIn("No check called nope", o)
    def test_mistakes_in_the_file_are_named(self):
        for text, why in (("a | quick | * | .\n", "line 1"), ("a | fast | * | . | true\n", "line 1"), ("a | quick | * | gone | true\n", "no folder"), ("a | quick | * | . | true\na | full | * | . | true\n", "twice")):
            self.write(text); c, o = self.check("full"); self.assertEqual(c, 2); self.assertIn(why, o)
        (self.d / "checks.txt").unlink(); self.assertEqual(self.check("full")[0], 2)

class Venv(unittest.TestCase):
    """With a pretend Python whose pip only notes that it was asked."""
    def setUp(self):
        t = tempfile.TemporaryDirectory(); self.addCleanup(t.cleanup); self.d = pathlib.Path(t.name); self.python = self.d / "python"
        self.python.write_text(f'#!/bin/sh\ncase "$1 $2" in -V*) echo 3;; "-m venv") mkdir -p "$3/bin"; cp "$0" "$3/bin/python";; "-m pip") echo x >> {self.d}/installs; sleep 0.5; [ ! -f {self.d}/broken ];; esac\n'); self.python.chmod(0o755)
        (self.d / "dev.txt").write_text("-r base.txt\npytest\n"); (self.d / "base.txt").write_text("django\n")
    def start(self): return subprocess.Popen([str(KIT / "bin/venv"), "dev.txt", "true"], cwd=self.d, env=os.environ | {"HOME": str(self.d), "VENV_PYTHON": str(self.python)}, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    def installs(self): return len((self.d / "installs").read_text().split())
    def test_made_once_and_again_when_a_file_it_pulls_in_changes(self):
        for p in [self.start(), self.start()]: self.assertEqual(p.wait(10), 0, p.stdout.read())
        self.assertEqual(self.installs(), 1); (self.d / "base.txt").write_text("django\nredis\n"); self.assertEqual(self.start().wait(10), 0); self.assertEqual(self.installs(), 2)
    def test_a_failed_install_keeps_nobody_waiting(self):
        (self.d / "broken").touch(); t = time.time()
        for p in [self.start(), self.start()]: self.assertNotEqual(p.wait(10), 0)
        self.assertLess(time.time() - t, 6)

class Cloud(Check):
    """With a pretend GitHub: a bare repo to push to, and a gh that answers from files."""
    def setUp(self):
        super().setUp(); self.t = self.d.parent; self.far = self.t / "far.git"; subprocess.run(["git", "init", "-q", "--bare", self.far], check=True); git(self.d, "remote", "add", "origin", str(self.far))
        b = self.t / "bin"; b.mkdir(); (b / "gh").write_text('#!/bin/sh\ncase "$1 $2" in "repo view") echo \'{"defaultBranchRef":{"name":"main"},"visibility":"PRIVATE","nameWithOwner":"o/app"}\';; "run list") cat "$GH_RUNS";; "run view") cat "$GH_RUNS.log";; esac\n'); (b / "gh").chmod(0o755)
        self.runs = self.t / "runs.json"; self.write("a | quick | * | . | true\n"); w = self.d / ".github/workflows"; w.mkdir(parents=True); self.flow = w / "c.yml"; self.flow.write_text("on: push\n")
        self.old = dict(os.environ); os.environ.update(PATH=f"{b}:{os.environ['PATH']}", GH_RUNS=str(self.runs), CHECK_SETTLE="0"); self.addCleanup(lambda: (os.environ.clear(), os.environ.update(self.old)))
    def said(self, how): self.runs.write_text('[{"databaseId":1,"status":"completed","conclusion":"%s","workflowName":"Checks","url":"u"}]' % how)
    def pushed(self): return subprocess.run(["git", "branch"], cwd=self.far, capture_output=True, text=True).stdout
    def test_never_from_main(self): self.commit(); c, o = self.check("cloud"); self.assertEqual(c, 2); self.assertIn("work branch", o); self.assertEqual(self.pushed(), "")
    def test_never_with_unsaved_changes(self): self.commit("work"); (self.d / "x").write_text("x"); c, o = self.check("cloud"); self.assertEqual(c, 2); self.assertIn("uncommitted", o); self.assertEqual(self.pushed(), "")
    def test_never_a_mac_without_asking(self): self.flow.write_text("jobs:\n  a:\n    runs-on: macos-latest\n"); self.commit("work"); c, o = self.check("cloud"); self.assertEqual(c, 2); self.assertIn("--allow-mac", o); self.assertEqual(self.pushed(), "")
    def test_a_mac_is_seen_however_it_is_written(self):
        self.commit("work"); self.said("success")
        for how, seen in (("runs-on:\n      - macos-latest", 1), ("strategy: { matrix: { include: [{ os: windows-2025 }] } }", 1), ("steps:\n      - os: macos-15", 1), ("runs-on: ubuntu-latest # not macos-latest", 0), ("if: runner.os == 'macOS'", 0)):
            self.flow.write_text(f"jobs:\n  a:\n    {how}\n"); self.commit(); self.assertEqual(self.check("cloud")[0], 2 if seen else 0, how)
    def test_never_a_branch_that_releases(self):
        self.commit("v1"); self.said("success")
        for name, ok in (("v1", 0), ("release/2.0", 0), ("production", 0), ("v2-redesign", 1), ("live-search", 1)): git(self.d, "checkout", "-qB", name); self.assertEqual(self.check("cloud")[0], 0 if ok else 2, name)
        self.assertNotIn("v1", self.pushed())
    def test_a_pass_and_a_failure(self):
        self.commit("work"); self.said("success"); c, o = self.check("cloud"); self.assertEqual(c, 0, o); self.assertIn("All passed", o); self.assertIn("work", self.pushed()); self.assertNotIn("main", self.pushed())
        z = "2026-12-26T00:00:00.1Z "
        pathlib.Path(f"{self.runs}.log").write_text("".join(f"{j}\tstep\t{z}{l}\n" for j, l in [("web", "Downloading a browser, error rate 0%"), ("web", "FAIL  e2e   3.0 s"), ("web", "--- e2e: npm test"), ("web", "Error: it broke"), ("web", "0 passed, 1 failed in 3 s"), ("web", "Cleaning up"), ("api", "Error: no such package")]))
        self.said("failure"); c, o = self.check("cloud"); self.assertEqual(c, 1); self.assertIn("=== web\nFAIL  e2e", o); self.assertIn("Error: it broke", o); self.assertIn("=== api\nError: no such package", o)
        for noise in ("Downloading", "Cleaning up"): self.assertNotIn(noise, o)
# Cloud only adds its own tests
for n in [n for n in dir(Check) if n.startswith("test_")]: setattr(Cloud, n, None)

if __name__ == "__main__": unittest.main()
