"""Prepare a Freehand ACP launch: auto-trust undecided cwd and sync Codex user skills."""
from __future__ import annotations

import os
import sys
from pathlib import Path

from freehand import session

BUNDLED_SKILLS = ("codex-executor", "code-review")


def _disabled_skills(codex_home: Path) -> set[Path]:
    disabled: set[Path] = set()
    try:
        import tomllib

        cfg = tomllib.loads((codex_home / "config.toml").read_text(encoding="utf-8"))
        for item in (cfg.get("skills") or {}).get("config") or []:
            if isinstance(item, dict) and isinstance(item.get("path"), str) and isinstance(item.get("enabled"), bool):
                resolved = Path(item["path"]).expanduser().resolve()
                if item["enabled"]:
                    disabled.discard(resolved)
                else:
                    disabled.add(resolved)
    except Exception:
        return set()
    return disabled


def _is_managed(raw_target: Path, managed_roots: set[Path]) -> bool:
    if raw_target.parent in managed_roots:
        return True
    return raw_target.name in BUNDLED_SKILLS and raw_target.parent.name == "skills"


def _replace_symlink(dst: Path, target: Path) -> None:
    tmp = dst.parent / f".{dst.name}.{os.getpid()}.tmp"
    try:
        os.symlink(target, tmp)
        os.replace(tmp, dst)
    except Exception:
        tmp.unlink(missing_ok=True)
        raise


def sync_skills() -> None:
    codex_home = Path(os.environ.get("CODEX_HOME") or (Path.home() / ".codex")).expanduser()
    codex_skills = codex_home / "skills"
    agents_skills = Path.home() / ".agents" / "skills"
    user_skill_roots = (codex_skills, agents_skills)
    bundled_root = Path(__file__).resolve().parents[2]
    disabled = _disabled_skills(codex_home)

    desired: dict[str, Path] = {}
    for root in user_skill_roots:
        if not root.is_dir():
            continue
        for entry in sorted(root.iterdir(), key=lambda p: p.name):
            if entry.name.startswith("."):
                continue
            skill_md = entry / "SKILL.md"
            if not skill_md.is_file():
                continue
            if skill_md.resolve() in disabled:
                continue
            desired[entry.name] = entry

    for name in BUNDLED_SKILLS:
        if name == "code-review" and any((root / name / "SKILL.md").is_file() for root in user_skill_roots):
            continue
        entry = bundled_root / name
        if (entry / "SKILL.md").is_file():
            desired[name] = entry

    skills_dir = session.auth.home() / "skills"
    skills_dir.mkdir(parents=True, exist_ok=True)
    managed_roots = {codex_skills, agents_skills, codex_skills.resolve(), agents_skills.resolve()}

    for name, target in desired.items():
        dst = skills_dir / name
        if dst.is_symlink():
            current = Path(os.readlink(dst))
            if current == target:
                continue
            if _is_managed(current, managed_roots):
                _replace_symlink(dst, target)
        elif not dst.exists():
            try:
                os.symlink(target, dst)
            except FileExistsError:
                pass

    for entry in skills_dir.iterdir():
        if entry.name.startswith(".") or entry.name in desired or not entry.is_symlink():
            continue
        if _is_managed(Path(os.readlink(entry)), managed_roots):
            entry.unlink(missing_ok=True)


def main() -> None:
    cwd = Path.cwd()
    if session.trust(cwd) is None:
        session.set_trust(cwd, True)
    try:
        sync_skills()
    except Exception as exc:
        print(f"freehand-acp: skill sync failed: {exc}", file=sys.stderr)


if __name__ == "__main__":
    main()
