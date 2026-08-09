-- Two additive changes for docs/decisions/0015-on-device-ios-extraction.md.

-- Records WHICH extractor produced a pose_extractions row, mirroring
-- video_clips.source's own pattern (0007_reference_source.sql) for the same
-- reason: with two real extraction implementations now existing side by
-- side (the deprecated-but-still-functional Python path, and the on-device
-- iOS SDK), anything downstream (band-building, debugging a divergence,
-- eventually retiring the Python path for real) needs to tell them apart
-- without guessing from timestamps or reverse-engineering which script ran.
--
--   'python'       - extractor/extract_poses.py, via scripts/pythonExtraction.ts.
--                    Still produced by the deprecated (not deleted)
--                    scripts/analyzeAttempt.ts / scripts/ingestReferences.ts.
--   'ios_ondevice' - the official MediaPipe iOS SDK, via
--                    app/modules/pose-extractor/ (attempts, on the phone) or
--                    mac-reference-harness/ (reference clips, via Simulator
--                    on a Mac) - the SAME extraction code either way, see
--                    that ADR.
--   null           - every row written before this migration. Not backfilled
--                    - they were all Python (extractor/ was the only
--                    extraction path that existed), but asserting that
--                    retroactively isn't this migration's job, and nothing
--                    reads this column expecting it on old rows.
--
-- Nullable and additive - nothing that reads pose_extractions today breaks.
alter table pose_extractions
  add column if not exists extraction_source text
    check (extraction_source is null or extraction_source in ('python', 'ios_ondevice'));

-- A third pgmq queue alongside extract_jobs/evaluate_jobs
-- (0006_queues.sql) - decouples "render the base skeleton stills once the
-- attempt video finishes uploading" from extraction (which now happens
-- on-device, before or independent of that upload) and from coaching (which
-- no longer needs to wait on either). See workers/src/mocapWorker.ts's own
-- updated doc comment for the repurposed consumer.
--
-- No new manual dashboard step needed - 0006_queues.sql's own header
-- documents the one-time Queues Postgres Module + "Expose Queues via
-- PostgREST" steps, already done for extract_jobs/evaluate_jobs to exist.
-- A new queue name is just a new pgmq.create() call against
-- infrastructure that's already enabled.
select pgmq.create('render_stills_jobs');
