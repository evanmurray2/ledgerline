# D-128: No reminder to save a full backup (Dec 27, 2026)

**Asked by the owner** (chat, Dec 27, 2026: "can you remove this popup its annoying", about "Save a full backup").

**Before.** Budget → Needs attention showed "Save a full backup" when the device had saved none for 30 days, and
counted it in the number of things that need attention.

**Decision.** The reminder is gone, with the per-device count behind it. A count already in a device's saved copy is
left there and not read.

**Not changed.** Settings → Backup and export still saves a full backup, and it is still the only copy that outlives
the Cloudflare account or damage found after 30 days (`docs/runbooks/restore.md`). Nothing reminds the person to save
one.
