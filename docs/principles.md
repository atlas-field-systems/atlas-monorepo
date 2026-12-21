# Principles

- Keep every system simple. Build the minimal version first.
- Old Atlas work added a lot for rare failures that never happened. Leave that out.
- When Atlas Next and Atlas Core v1 differ, start from Atlas Next. Core v1 mostly added edge-case handling.
- While Atlas is early in development, when something fails it stops safely and Atlas does not try to recover it. Example: a rebooted Asset fails all its work instead of resuming it. This may change once Atlas matures.
