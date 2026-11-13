-- Fail fast rather than queue live API queries behind the ALTER's lock.
set local lock_timeout = '5s';

-- How far the GPU tracker has got on an attempt it is tracking, so the app can
-- draw a real progress bar during "Tracking your swing". api/ writes it from the
-- tracker's progress events (best-effort, about once a second, only while the
-- attempt is `tracking`): {"stage": "body", "fraction": 0.42, "reportedAt": "<iso>"}.
--
-- Additive and backwards compatible: nullable, no default, and the deployed api
-- neither reads nor writes it until the next deploy.
alter table public.video_clips add column if not exists tracking_progress jsonb;
