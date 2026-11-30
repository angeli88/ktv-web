from __future__ import annotations

import argparse
import json

from .lyrics import fetch_lyric_candidate, search_lyric_candidates


def _duration(value: str) -> float:
    try:
        return max(0.0, float(value or 0))
    except ValueError:
        return 0.0


def main() -> int:
    parser = argparse.ArgumentParser(description="Search and fetch KTV lyric versions")
    commands = parser.add_subparsers(dest="command", required=True)

    search = commands.add_parser("search")
    search.add_argument("--keyword", default="")
    search.add_argument("--title", default="")
    search.add_argument("--artist", default="")
    search.add_argument("--duration", type=_duration, default=0)

    fetch = commands.add_parser("fetch")
    fetch.add_argument("--source", required=True)
    fetch.add_argument("--provider-id", required=True)
    fetch.add_argument("--title", default="")
    fetch.add_argument("--artist", default="")
    fetch.add_argument("--duration", type=_duration, default=0)

    args = parser.parse_args()
    try:
        if args.command == "search":
            payload = search_lyric_candidates(
                keyword=args.keyword,
                title=args.title,
                artist=args.artist,
                duration=args.duration,
            )
        else:
            payload = {
                "lyric": fetch_lyric_candidate(
                    source=args.source,
                    provider_id=args.provider_id,
                    title=args.title,
                    artist=args.artist,
                    duration=args.duration,
                )
            }
    except Exception as error:
        print(json.dumps({"error": str(error)}, ensure_ascii=False))
        return 1
    print(json.dumps(payload, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
