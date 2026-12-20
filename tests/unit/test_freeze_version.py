"""scripts/freeze-version.py: which version a commit resolves to.

The release build's verify-version job compares this against the pushed tag,
so a wrong answer here refuses a release (it refused v2.1.0's first build).
"""
import importlib.util
import subprocess
from pathlib import Path

import pytest

_SPEC = importlib.util.spec_from_file_location(
    "_freeze_version", Path(__file__).resolve().parents[2] / "scripts" / "freeze-version.py")
fv = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(fv)


def _git(repo, *args):
    subprocess.run(["git", *args], cwd=repo, check=True, capture_output=True,
                   env={"GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@t", "GIT_COMMITTER_NAME": "t",
                        "GIT_COMMITTER_EMAIL": "t@t", "HOME": str(repo), "PATH": "/usr/bin:/bin:/usr/local/bin"})


@pytest.fixture
def repo(tmp_path):
    _git(tmp_path, "init", "-q")
    (tmp_path / "f").write_text("1")
    _git(tmp_path, "add", "f")
    _git(tmp_path, "commit", "-qm", "one")
    return tmp_path


def test_a_release_outranks_its_prerelease_on_the_same_commit(repo):
    # What CI sees after a fast-forward release: the prerelease annotated, and
    # the tag that triggered the run re-fetched by actions/checkout as lightweight.
    _git(repo, "tag", "-a", "v2.1.0-prerelease.2", "-m", "pre")
    _git(repo, "tag", "v2.1.0")
    assert fv._git_describe(repo) == "2.1.0"


def test_a_prerelease_alone_names_itself(repo):
    _git(repo, "tag", "-a", "v2.1.0-prerelease.2", "-m", "pre")
    assert fv._git_describe(repo) == "2.1.0-prerelease.2"


def test_a_commit_past_its_tag_still_describes_the_distance(repo):
    _git(repo, "tag", "-a", "v2.1.0", "-m", "rel")
    (repo / "f").write_text("2")
    _git(repo, "commit", "-qam", "two")
    assert fv._git_describe(repo).startswith("2.1.0-1-g")


def test_a_dirty_tree_is_never_reported_as_the_release(repo):
    _git(repo, "tag", "-a", "v2.1.0", "-m", "rel")
    (repo / "f").write_text("dirty")
    assert fv._git_describe(repo) == "2.1.0-dirty"


@pytest.mark.parametrize(("lower", "higher"), [
    ("v2.1.0-prerelease.2", "v2.1.0"),
    ("v2.1.0-prerelease.9", "v2.1.0-prerelease.10"),
    ("v2.0.0", "v2.1.0-prerelease.1"),
    ("v2.1.0", "v2.1.1"),
])
def test_version_tags_rank_as_versions(lower, higher):
    assert fv._version_rank(lower) < fv._version_rank(higher)


def test_a_tag_that_is_not_a_version_is_ignored():
    assert fv._version_rank("announcements") is None
