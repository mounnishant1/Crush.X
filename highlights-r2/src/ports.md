# Highlights UI service contract

The controller receives an adapter object:
- `ownerId`, `isOwner`: immutable for this mounted session, derived from actual authenticated identity.
- `snapshot(): Promise<{highlights, archived, stories, assets}>`: authorized projections only. Story rows: id, title, date (ISO), kind image/video, src (signed URL), optional poster (signed thumbnail), duration (seconds). Archive selection rows are owner-only. Assets: id, src; include only owned/authorized cover references. For visitor playback, return only viewable highlight stories.
- `mutate(command): Promise<{id, version, status}>`: server-authoritative; reject with typed errors. Request ID remains stable on retry. Expected version required for every mutation except create.
- `uploadCover(file): Promise<{id,src}>`: OS picker/file input; upload via the existing asset service and verify decode, MIME, malware scan, owner, dimensions, quota, and status on server. Return only when ready.
- `link(id)`: actual configured HTTPS app deep link; no signed media tokens.
- `copyLink(link)`, `shareExternal({link,title})`, `sendTo({link,title,id})`: connect existing clipboard/native share/DM recipient sheet. No auto-send.
- Optional `importStory(file)`: demo only; never use to bypass publishing/archive policy.
Destroy and remount controller on account change; abort adapter calls or drop late responses.
