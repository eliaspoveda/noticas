-- pg_cron logs every run in cron.job_run_details and never clears it. The reminders job runs every
-- minute, so the log grows about 6 MB a day whatever the number of users. Keep one day of it: enough to
-- see whether last night's daily jobs and the recent reminder runs succeeded.

begin;

delete from cron.job_run_details where start_time < now() - interval '1 day';

-- cron.schedule replaces a job of the same name, so running this again is harmless.
select cron.schedule('noticas-clear-job-run-log', '29 3 * * *', $job$
  delete from cron.job_run_details where start_time < now() - interval '1 day';
$job$);

commit;
