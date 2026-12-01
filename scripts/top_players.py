#!/usr/bin/env python3
"""Fetch Firestore stats in parallel and print the top players leaderboard."""

import argparse
import json
import re
import sys
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CONFIG_PATH = ROOT / "js" / "firebase-config.js"
DEFAULT_PROJECT_ID = "quizlet-buque-226"

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")


def read_project_id() -> str:
    if CONFIG_PATH.exists():
        m = re.search(r'projectId\s*:\s*["\']([^"\']+)["\']', CONFIG_PATH.read_text(encoding="utf-8"))
        if m and not m.group(1).startswith("YOUR_"):
            return m.group(1)
    return DEFAULT_PROJECT_ID


def unwrap(val: dict):
    if "integerValue" in val:
        return int(val["integerValue"])
    if "doubleValue" in val:
        return float(val["doubleValue"])
    if "stringValue" in val:
        return val["stringValue"]
    if "booleanValue" in val:
        return val["booleanValue"]
    if "nullValue" in val:
        return None
    if "arrayValue" in val:
        return [unwrap(v) for v in val["arrayValue"].get("values", [])]
    if "mapValue" in val:
        return {k: unwrap(v) for k, v in val["mapValue"].get("fields", {}).items()}
    return None


def fetch_collection(base_url: str, col: str) -> dict[str, dict]:
    docs: dict[str, dict] = {}
    token = None
    while True:
        url = f"{base_url}/{col}?pageSize=300"
        if token:
            url += "&pageToken=" + urllib.parse.quote(token)
        with urllib.request.urlopen(url, timeout=15) as resp:
            payload = json.loads(resp.read().decode("utf-8"))
        for doc in payload.get("documents", []):
            doc_id = doc["name"].rsplit("/", 1)[-1]
            docs[doc_id] = {k: unwrap(v) for k, v in doc.get("fields", {}).items()}
        token = payload.get("nextPageToken")
        if not token:
            break
    return docs


def fmt_duration(ms: int | float) -> str:
    sec = max(0, int(ms // 1000))
    if sec < 60:
        return f"{sec}s"
    minutes = sec // 60
    if minutes < 60:
        return f"{minutes}m"
    hours, rem = divmod(minutes, 60)
    return f"{hours}h {rem:02d}m"


def print_table(title: str, rows: list[dict], top_n: int) -> None:
    print(f"\n=== {title} ===")
    print(f"{'#':>2}  {'Buque':<20} {'Famss':<12} {'Parties':>7} {'(M/Q)':<11} {'Swipes':>6} {'Acquis':>6} {'Temps':>8}")
    print("-" * 82)
    for idx, r in enumerate(rows[:top_n], 1):
        mq = f"({r['matchGames']}/{r['quizGames']})"
        print(
            f"{idx:>2}. {r['buque'][:20]:<20} {r['famss'][:12]:<12} "
            f"{r['games']:>7} {mq:<11} {r['swipes']:>6} {r['mastered']:>6} {fmt_duration(r['timeMs']):>8}"
        )


def main() -> None:
    parser = argparse.ArgumentParser(description="Classement des plus gros joueurs (Firestore)")
    parser.add_argument("-n", "--top", type=int, default=10, help="Nombre de joueurs a afficher (defaut: 10)")
    parser.add_argument(
        "-s",
        "--sort",
        choices=("all", "games", "time", "swipes"),
        default="all",
        help="Critere de tri (defaut: all)",
    )
    args = parser.parse_args()

    project_id = read_project_id()
    base_url = f"https://firestore.googleapis.com/v1/projects/{project_id}/databases/(default)/documents"

    with ThreadPoolExecutor(max_workers=4) as pool:
        f_stats = pool.submit(fetch_collection, base_url, "stats")
        f_match = pool.submit(fetch_collection, base_url, "scores_match")
        f_quiz = pool.submit(fetch_collection, base_url, "scores_quiz")
        f_prog = pool.submit(fetch_collection, base_url, "progress")
        stats, scores_match, scores_quiz, progress = (
            f_stats.result(),
            f_match.result(),
            f_quiz.result(),
            f_prog.result(),
        )

    names: dict[str, tuple[str, str]] = {}
    for src in (scores_match, scores_quiz):
        for k, v in src.items():
            if v.get("buque") or v.get("famss"):
                names[k] = (str(v.get("buque", "")), str(v.get("famss", "")))

    rows: list[dict] = []
    for k, s in stats.items():
        if k in names:
            buque, famss = names[k]
        elif "__" in k:
            buque, famss = k.split("__", 1)
        else:
            buque, famss = k, ""
        mg = int(s.get("matchGames") or 0)
        qg = int(s.get("quizGames") or 0)
        rows.append(
            {
                "key": k,
                "buque": buque,
                "famss": famss,
                "games": mg + qg,
                "matchGames": mg,
                "quizGames": qg,
                "swipes": int(s.get("cardsSwiped") or 0),
                "timeMs": float(s.get("timeSpentMs") or 0),
                "mastered": len(progress.get(k, {}).get("mastered", []) or []),
            }
        )

    total_games = sum(r["games"] for r in rows)
    total_swipes = sum(r["swipes"] for r in rows)
    total_ms = sum(r["timeMs"] for r in rows)
    print(
        f"Promo {project_id} — {len(rows)} profils stats ({len(progress)} avec progression) | "
        f"{total_games} parties | {total_swipes} swipes | {fmt_duration(total_ms)} cumules"
    )

    if args.sort in ("all", "games"):
        print_table(
            f"TOP {args.top} PAR PARTIES JOUEES",
            sorted(rows, key=lambda r: (-r["games"], -r["swipes"], -r["timeMs"])),
            args.top,
        )
    if args.sort in ("all", "time"):
        print_table(
            f"TOP {args.top} PAR TEMPS PASSE",
            sorted(rows, key=lambda r: (-r["timeMs"], -r["games"], -r["swipes"])),
            args.top,
        )
    if args.sort in ("all", "swipes"):
        print_table(
            f"TOP {args.top} PAR CARTES SWIPEES",
            sorted(rows, key=lambda r: (-r["swipes"], -r["games"], -r["timeMs"])),
            args.top,
        )


if __name__ == "__main__":
    main()
