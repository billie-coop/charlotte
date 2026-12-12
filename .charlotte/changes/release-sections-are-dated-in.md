---
charlotte: minor
---

Release sections are dated in the config's new `timeZone` (an IANA name such as `America/Vancouver`), else on the machine's local date instead of UTC. A CI runner's clock is UTC, so a repo released from CI sets `timeZone`.
