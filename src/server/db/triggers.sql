-- Current database-enforced business rules. Edit this source, then run pnpm db:generate.
-- Each trigger is one statement; the generator preserves it in a frozen migration.

-- Advancing a discard generation and removing answers must be one atomic write.
CREATE TRIGGER application_draft_discard_insert
AFTER INSERT ON application_draft_generation
BEGIN
  DELETE FROM application_draft WHERE user_id = NEW.user_id;
END;
--> statement-breakpoint
CREATE TRIGGER application_draft_discard_update
AFTER UPDATE OF generation ON application_draft_generation
BEGIN
  DELETE FROM application_draft WHERE user_id = NEW.user_id;
END;
--> statement-breakpoint

-- Check eligibility and capacity inside SQLite so concurrent writes cannot overbook.
CREATE TRIGGER signup_confirm_insert
BEFORE INSERT ON signup WHEN NEW.status = 'confirmed'
BEGIN
  SELECT RAISE(ABORT, 'signup_not_eligible')
  WHERE NOT EXISTS (
    SELECT 1 FROM event e
    WHERE e.id = NEW.event_id AND (
      (e.open = 1 AND e.starts_at > CAST(round((julianday('now') - 2440587.5) * 86400000) AS INTEGER))
      -- Organizers can record past attendance after registration has closed.
      OR (e.starts_at <= CAST(round((julianday('now') - 2440587.5) * 86400000) AS INTEGER)
        AND EXISTS (SELECT 1 FROM user u JOIN volunteer_status v ON v.user_id = u.id
          JOIN profile p ON p.user_id = u.id
          WHERE u.id = NEW.added_by AND u.role = 'organizer' AND u.deleted_at IS NULL
            AND u.email_verified = 1 AND v.active = 1))
      )
      AND ((NEW.user_id IS NULL AND (coalesce(e.includes_orientation, e.type = 'orientation') OR NEW.manual_new = 0))
        OR EXISTS (SELECT 1 FROM volunteer_status v JOIN profile p ON p.user_id = v.user_id
          WHERE v.user_id = NEW.user_id AND v.active = 1
            AND (v.registration_approved = 1 OR EXISTS (SELECT 1 FROM user WHERE id = v.user_id AND role = 'organizer'))
            AND (coalesce(e.includes_orientation, e.type = 'orientation') OR v.patrol_approved = 1)))
  );
  SELECT RAISE(ABORT, 'event_full')
  WHERE (SELECT count(*) FROM signup WHERE event_id = NEW.event_id AND status = 'confirmed')
    >= (SELECT spots FROM event WHERE id = NEW.event_id);
  -- Volunteers awaiting patrol approval are new, regardless of attendance or team.
  SELECT RAISE(ABORT, 'orientation_places_full')
  WHERE EXISTS (SELECT 1 FROM event e WHERE e.id = NEW.event_id
      AND coalesce(e.includes_orientation, e.type = 'orientation'))
    AND (CASE WHEN NEW.user_id IS NULL THEN NEW.manual_new ELSE NOT EXISTS (SELECT 1 FROM volunteer_status v WHERE v.user_id = NEW.user_id AND v.patrol_approved = 1) END)
    AND (SELECT count(*) FROM signup s WHERE s.event_id = NEW.event_id AND s.status = 'confirmed'
      AND (CASE WHEN s.user_id IS NULL THEN s.manual_new ELSE NOT EXISTS (SELECT 1 FROM volunteer_status v WHERE v.user_id = s.user_id AND v.patrol_approved = 1) END)) >=
        (SELECT max_new_volunteers FROM event WHERE id = NEW.event_id);
  -- Count the candidate as well as existing bookings, then leave room for every
  -- outstanding reservation. Extras of either category share the general pool.
  SELECT RAISE(ABORT, 'signup_places_reserved')
  FROM event e CROSS JOIN (
    SELECT count(*) AS total,
      coalesce(sum(CASE WHEN booked.user_id IS NULL THEN booked.manual_medic = 1 AND booked.manual_new = 0 ELSE EXISTS (SELECT 1 FROM profile p JOIN volunteer_status v ON v.user_id = p.user_id
        WHERE p.user_id = booked.user_id AND v.registration_approved = 1 AND v.patrol_approved = 1
          AND EXISTS (SELECT 1 FROM json_each(p.teams) WHERE value = 'medic')
          AND p.medical_certification_issued IS NOT NULL AND json_array_length(p.medical_certifications)=1
          AND (p.medical_certification_until > max(CAST(round((julianday('now') - 2440587.5) * 86400000) AS INTEGER), (SELECT starts_at FROM event WHERE id=NEW.event_id))
            OR (p.medical_certification_expiry IS NULL AND json_extract(p.medical_certifications,'$[0]')='other' AND length(trim(p.training_experience))>0))) END), 0) AS medics,
      coalesce(sum(CASE WHEN booked.user_id IS NULL THEN booked.manual_new ELSE NOT EXISTS (SELECT 1 FROM volunteer_status v WHERE v.user_id = booked.user_id AND v.patrol_approved = 1) END), 0) AS new_volunteers
    FROM (SELECT user_id, manual_medic, manual_new FROM signup WHERE event_id = NEW.event_id AND status = 'confirmed'
      UNION ALL SELECT NEW.user_id, NEW.manual_medic, NEW.manual_new) booked
  ) counts
  WHERE e.id = NEW.event_id AND counts.total + max(0, e.min_medic_spots - counts.medics)
    + CASE WHEN coalesce(e.includes_orientation, e.type = 'orientation') THEN max(0, e.min_new_volunteer_spots - counts.new_volunteers) ELSE 0 END > e.spots;
END;
--> statement-breakpoint

-- Series dates open for signup two months ahead. The materialization frontier
-- also keeps a far-future row closed when maintenance has not run yet.
CREATE TRIGGER signup_recurring_window_insert
BEFORE INSERT ON signup WHEN NEW.status = 'confirmed'
BEGIN
  SELECT RAISE(ABORT, 'recurring_signup_window') WHERE EXISTS (
    SELECT 1 FROM event e JOIN patrol_series ps ON ps.id = e.series_id
    WHERE e.id = NEW.event_id
      AND e.starts_at > CAST(round((julianday('now') - 2440587.5) * 86400000) AS INTEGER)
      AND e.starts_at >= ps.generation_until
  );
END;
--> statement-breakpoint
CREATE TRIGGER signup_recurring_window_update
BEFORE UPDATE OF status, event_id, user_id, manual_medic, manual_new ON signup WHEN NEW.status = 'confirmed'
BEGIN
  SELECT RAISE(ABORT, 'recurring_signup_window') WHERE EXISTS (
    SELECT 1 FROM event e JOIN patrol_series ps ON ps.id = e.series_id
    WHERE e.id = NEW.event_id AND e.starts_at >= ps.generation_until
  );
END;
--> statement-breakpoint

-- Occurrence identity is permanent and cancellations stop regeneration. An exception
-- edits starts_at, never its nominal date; generation can only insert missing keys.
CREATE TRIGGER recurring_occurrence_identity
BEFORE UPDATE OF id, type, series_id, occurrence_date ON event
WHEN (OLD.series_id IS NOT NULL OR NEW.series_id IS NOT NULL)
  AND (NEW.id IS NOT OLD.id OR NEW.type IS NOT OLD.type
    OR NEW.series_id IS NOT OLD.series_id OR NEW.occurrence_date IS NOT OLD.occurrence_date)
BEGIN
  SELECT RAISE(ABORT, 'recurring_occurrence_identity');
END;
--> statement-breakpoint
CREATE TRIGGER recurring_occurrence_no_delete
BEFORE DELETE ON event WHEN OLD.series_id IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'recurring_occurrence_tombstone');
END;
--> statement-breakpoint
-- Only a future, undeleted date still on its series' schedule can be restored.
CREATE TRIGGER recurring_occurrence_no_restore
BEFORE UPDATE OF cancelled_at ON event
WHEN OLD.series_id IS NOT NULL AND OLD.cancelled_at IS NOT NULL AND NEW.cancelled_at IS NOT OLD.cancelled_at
BEGIN
  SELECT RAISE(ABORT, 'recurring_occurrence_tombstone') WHERE NEW.cancelled_at IS NOT NULL
    OR OLD.starts_at <= CAST(round((julianday('now') - 2440587.5) * 86400000) AS INTEGER)
    OR EXISTS(SELECT 1 FROM event_audit a WHERE a.event_id = OLD.id AND a.action = 'deleted')
    OR NOT EXISTS(SELECT 1 FROM patrol_series ps WHERE ps.id = OLD.series_id
      AND NOT EXISTS(SELECT 1 FROM patrol_series_audit a WHERE a.series_id = ps.id AND a.action = 'deleted')
      AND (ps.stopped_from IS NULL OR OLD.occurrence_date < ps.stopped_from)
      AND (ps.end_date IS NULL OR OLD.occurrence_date <= ps.end_date)
      -- The cadence restarts at the latest template that sets an interval.
      AND CAST(julianday(OLD.occurrence_date) - julianday(coalesce(
        (SELECT t.effective_date FROM patrol_series_template t WHERE t.series_id = ps.id
          AND t.effective_date <= OLD.occurrence_date AND t.interval_weeks IS NOT NULL
          ORDER BY t.effective_date DESC LIMIT 1), ps.first_date)) AS INTEGER)
        % (7 * coalesce(
        (SELECT t.interval_weeks FROM patrol_series_template t WHERE t.series_id = ps.id
          AND t.effective_date <= OLD.occurrence_date AND t.interval_weeks IS NOT NULL
          ORDER BY t.effective_date DESC LIMIT 1), ps.interval_weeks)) = 0);
END;
--> statement-breakpoint
CREATE TRIGGER recurring_occurrence_created
AFTER INSERT ON event WHEN NEW.series_id IS NOT NULL
BEGIN
  INSERT INTO event_audit (id, event_id, actor_id, action, changed_fields, created_at)
    VALUES (lower(hex(randomblob(16))), NEW.id, NEW.created_by,
      'series_occurrence_created', '["seriesId","occurrenceDate"]', NEW.created_at);
END;
--> statement-breakpoint
CREATE TRIGGER patrol_series_identity_immutable
BEFORE UPDATE OF id, first_date, time_zone ON patrol_series
WHEN NEW.id IS NOT OLD.id OR NEW.first_date IS NOT OLD.first_date OR NEW.time_zone IS NOT OLD.time_zone
BEGIN
  SELECT RAISE(ABORT, 'patrol_series_identity_immutable');
END;
--> statement-breakpoint
CREATE TRIGGER signup_confirm_update
BEFORE UPDATE OF status, event_id, user_id, manual_medic, manual_new ON signup WHEN NEW.status = 'confirmed'
BEGIN
  SELECT RAISE(ABORT, 'signup_not_eligible')
  WHERE NOT EXISTS (
    SELECT 1 FROM event e
    WHERE e.id = NEW.event_id AND e.open = 1
      AND e.starts_at > CAST(round((julianday('now') - 2440587.5) * 86400000) AS INTEGER)
      AND ((NEW.user_id IS NULL AND (coalesce(e.includes_orientation, e.type = 'orientation') OR NEW.manual_new = 0))
        OR EXISTS (SELECT 1 FROM volunteer_status v JOIN profile p ON p.user_id = v.user_id
          WHERE v.user_id = NEW.user_id AND v.active = 1
            AND (v.registration_approved = 1 OR EXISTS (SELECT 1 FROM user WHERE id = v.user_id AND role = 'organizer'))
            AND (coalesce(e.includes_orientation, e.type = 'orientation') OR v.patrol_approved = 1)))
  );
  SELECT RAISE(ABORT, 'event_full')
  WHERE (SELECT count(*) FROM signup WHERE event_id = NEW.event_id AND status = 'confirmed' AND id != OLD.id)
    >= (SELECT spots FROM event WHERE id = NEW.event_id);
  SELECT RAISE(ABORT, 'orientation_places_full')
  WHERE EXISTS (SELECT 1 FROM event e WHERE e.id = NEW.event_id
      AND coalesce(e.includes_orientation, e.type = 'orientation'))
    AND (CASE WHEN NEW.user_id IS NULL THEN NEW.manual_new ELSE NOT EXISTS (SELECT 1 FROM volunteer_status v WHERE v.user_id = NEW.user_id AND v.patrol_approved = 1) END)
    AND (SELECT count(*) FROM signup s WHERE s.event_id = NEW.event_id AND s.status = 'confirmed' AND s.id != OLD.id
      AND (CASE WHEN s.user_id IS NULL THEN s.manual_new ELSE NOT EXISTS (SELECT 1 FROM volunteer_status v WHERE v.user_id = s.user_id AND v.patrol_approved = 1) END)) >=
        (SELECT max_new_volunteers FROM event WHERE id = NEW.event_id);
  SELECT RAISE(ABORT, 'signup_places_reserved')
  FROM event e CROSS JOIN (
    SELECT count(*) AS total,
      coalesce(sum(CASE WHEN booked.user_id IS NULL THEN booked.manual_medic = 1 AND booked.manual_new = 0 ELSE EXISTS (SELECT 1 FROM profile p JOIN volunteer_status v ON v.user_id = p.user_id
        WHERE p.user_id = booked.user_id AND v.registration_approved = 1 AND v.patrol_approved = 1
          AND EXISTS (SELECT 1 FROM json_each(p.teams) WHERE value = 'medic')
          AND p.medical_certification_issued IS NOT NULL AND json_array_length(p.medical_certifications)=1
          AND (p.medical_certification_until > max(CAST(round((julianday('now') - 2440587.5) * 86400000) AS INTEGER), (SELECT starts_at FROM event WHERE id=NEW.event_id))
            OR (p.medical_certification_expiry IS NULL AND json_extract(p.medical_certifications,'$[0]')='other' AND length(trim(p.training_experience))>0))) END), 0) AS medics,
      coalesce(sum(CASE WHEN booked.user_id IS NULL THEN booked.manual_new ELSE NOT EXISTS (SELECT 1 FROM volunteer_status v WHERE v.user_id = booked.user_id AND v.patrol_approved = 1) END), 0) AS new_volunteers
    FROM (SELECT user_id, manual_medic, manual_new FROM signup WHERE event_id = NEW.event_id AND status = 'confirmed' AND id != OLD.id
      UNION ALL SELECT NEW.user_id, NEW.manual_medic, NEW.manual_new) booked
  ) counts
  WHERE e.id = NEW.event_id AND counts.total + max(0, e.min_medic_spots - counts.medics)
    + CASE WHEN coalesce(e.includes_orientation, e.type = 'orientation') THEN max(0, e.min_new_volunteer_spots - counts.new_volunteers) ELSE 0 END > e.spots;
END;
--> statement-breakpoint
CREATE TRIGGER event_capacity_update
BEFORE UPDATE OF spots ON event
BEGIN
  SELECT RAISE(ABORT, 'capacity_below_signups')
  WHERE NEW.spots < (SELECT count(*) FROM signup WHERE event_id = OLD.id AND status = 'confirmed');
END;
--> statement-breakpoint

-- A pending email-sending edit holds its limits until it runs or is undone, so
-- the roster must fit both the current and the pending limits.
CREATE TRIGGER event_capacity_hold_insert
BEFORE INSERT ON event_capacity_hold
BEGIN
  SELECT RAISE(ABORT, 'capacity_below_signups')
  WHERE NEW.spots < (SELECT count(*) FROM signup WHERE event_id = NEW.event_id AND status = 'confirmed');
  SELECT RAISE(ABORT, 'orientation_edit_conflict')
  FROM (
    SELECT count(*) AS total,
      coalesce(sum(CASE WHEN s.user_id IS NULL THEN s.manual_medic = 1 AND s.manual_new = 0 ELSE EXISTS (SELECT 1 FROM profile p JOIN volunteer_status v ON v.user_id = p.user_id
        WHERE p.user_id = s.user_id AND v.registration_approved = 1 AND v.patrol_approved = 1
          AND EXISTS (SELECT 1 FROM json_each(p.teams) WHERE value = 'medic')
          AND p.medical_certification_issued IS NOT NULL AND json_array_length(p.medical_certifications)=1
          AND (p.medical_certification_until > max(CAST(round((julianday('now') - 2440587.5) * 86400000) AS INTEGER), (SELECT starts_at FROM event WHERE id=NEW.event_id))
            OR (p.medical_certification_expiry IS NULL AND json_extract(p.medical_certifications,'$[0]')='other' AND length(trim(p.training_experience))>0))) END), 0) AS medics,
      coalesce(sum(CASE WHEN s.user_id IS NULL THEN s.manual_new ELSE NOT EXISTS (SELECT 1 FROM volunteer_status v WHERE v.user_id = s.user_id AND v.patrol_approved = 1) END), 0) AS new_volunteers
    FROM signup s WHERE s.event_id = NEW.event_id AND s.status = 'confirmed'
  ) counts
  WHERE counts.total + max(0, NEW.min_medic_spots - counts.medics)
      + CASE WHEN NEW.includes_orientation THEN max(0, NEW.min_new_volunteer_spots - counts.new_volunteers) ELSE 0 END > NEW.spots
    OR (NEW.includes_orientation AND counts.new_volunteers > NEW.max_new_volunteers);
END;
--> statement-breakpoint
CREATE TRIGGER signup_capacity_hold_insert
BEFORE INSERT ON signup WHEN NEW.status = 'confirmed'
  AND EXISTS (SELECT 1 FROM event_capacity_hold WHERE event_id = NEW.event_id)
BEGIN
  SELECT RAISE(ABORT, 'event_full')
  FROM event_capacity_hold h CROSS JOIN (
    SELECT count(*) AS total,
      coalesce(sum(CASE WHEN booked.user_id IS NULL THEN booked.manual_medic = 1 AND booked.manual_new = 0 ELSE EXISTS (SELECT 1 FROM profile p JOIN volunteer_status v ON v.user_id = p.user_id
        WHERE p.user_id = booked.user_id AND v.registration_approved = 1 AND v.patrol_approved = 1
          AND EXISTS (SELECT 1 FROM json_each(p.teams) WHERE value = 'medic')
          AND p.medical_certification_issued IS NOT NULL AND json_array_length(p.medical_certifications)=1
          AND (p.medical_certification_until > max(CAST(round((julianday('now') - 2440587.5) * 86400000) AS INTEGER), (SELECT starts_at FROM event WHERE id=NEW.event_id))
            OR (p.medical_certification_expiry IS NULL AND json_extract(p.medical_certifications,'$[0]')='other' AND length(trim(p.training_experience))>0))) END), 0) AS medics,
      coalesce(sum(CASE WHEN booked.user_id IS NULL THEN booked.manual_new ELSE NOT EXISTS (SELECT 1 FROM volunteer_status v WHERE v.user_id = booked.user_id AND v.patrol_approved = 1) END), 0) AS new_volunteers
    FROM (SELECT user_id, manual_medic, manual_new FROM signup WHERE event_id = NEW.event_id AND status = 'confirmed'
      UNION ALL SELECT NEW.user_id, NEW.manual_medic, NEW.manual_new) booked
  ) counts
  WHERE h.event_id = NEW.event_id AND (counts.total + max(0, h.min_medic_spots - counts.medics)
      + CASE WHEN h.includes_orientation THEN max(0, h.min_new_volunteer_spots - counts.new_volunteers) ELSE 0 END > h.spots
    OR (h.includes_orientation AND counts.new_volunteers > h.max_new_volunteers));
END;
--> statement-breakpoint
CREATE TRIGGER signup_capacity_hold_update
BEFORE UPDATE OF status, event_id, user_id, manual_medic, manual_new ON signup WHEN NEW.status = 'confirmed'
  AND EXISTS (SELECT 1 FROM event_capacity_hold WHERE event_id = NEW.event_id)
BEGIN
  SELECT RAISE(ABORT, 'event_full')
  FROM event_capacity_hold h CROSS JOIN (
    SELECT count(*) AS total,
      coalesce(sum(CASE WHEN booked.user_id IS NULL THEN booked.manual_medic = 1 AND booked.manual_new = 0 ELSE EXISTS (SELECT 1 FROM profile p JOIN volunteer_status v ON v.user_id = p.user_id
        WHERE p.user_id = booked.user_id AND v.registration_approved = 1 AND v.patrol_approved = 1
          AND EXISTS (SELECT 1 FROM json_each(p.teams) WHERE value = 'medic')
          AND p.medical_certification_issued IS NOT NULL AND json_array_length(p.medical_certifications)=1
          AND (p.medical_certification_until > max(CAST(round((julianday('now') - 2440587.5) * 86400000) AS INTEGER), (SELECT starts_at FROM event WHERE id=NEW.event_id))
            OR (p.medical_certification_expiry IS NULL AND json_extract(p.medical_certifications,'$[0]')='other' AND length(trim(p.training_experience))>0))) END), 0) AS medics,
      coalesce(sum(CASE WHEN booked.user_id IS NULL THEN booked.manual_new ELSE NOT EXISTS (SELECT 1 FROM volunteer_status v WHERE v.user_id = booked.user_id AND v.patrol_approved = 1) END), 0) AS new_volunteers
    FROM (SELECT user_id, manual_medic, manual_new FROM signup WHERE event_id = NEW.event_id AND status = 'confirmed' AND id != OLD.id
      UNION ALL SELECT NEW.user_id, NEW.manual_medic, NEW.manual_new) booked
  ) counts
  WHERE h.event_id = NEW.event_id AND (counts.total + max(0, h.min_medic_spots - counts.medics)
      + CASE WHEN h.includes_orientation THEN max(0, h.min_new_volunteer_spots - counts.new_volunteers) ELSE 0 END > h.spots
    OR (h.includes_orientation AND counts.new_volunteers > h.max_new_volunteers));
END;
--> statement-breakpoint

-- Edits never discard bookings or completion history. Invalid individual and
-- this-and-future changes fail in the same transaction as templates/audits.
-- Additive guards leave historical one-place rows untouched. Cancellation and
-- recurrence coverage maintenance do not require editing those legacy defaults.
CREATE TRIGGER event_orientation_capacity_insert
BEFORE INSERT ON event
BEGIN
  SELECT RAISE(ABORT, 'event_invalid_unregister_minutes') WHERE
    typeof(NEW.unregister_minutes) != 'integer' OR NEW.unregister_minutes NOT BETWEEN 0 AND 10080;
  SELECT RAISE(ABORT, 'event_invalid_limits') WHERE
    typeof(NEW.min_medic_spots) != 'integer' OR NEW.min_medic_spots NOT BETWEEN 0 AND 100
    OR typeof(NEW.min_new_volunteer_spots) != 'integer' OR NEW.min_new_volunteer_spots NOT BETWEEN 0 AND 100
    OR typeof(NEW.max_new_volunteers) != 'integer' OR NEW.max_new_volunteers NOT BETWEEN NEW.min_new_volunteer_spots AND 100;
  SELECT RAISE(ABORT, 'event_minimum_capacity') WHERE NEW.spots < NEW.min_medic_spots
    + CASE WHEN coalesce(NEW.includes_orientation, NEW.type = 'orientation') THEN NEW.min_new_volunteer_spots ELSE 0 END;
END;
--> statement-breakpoint
CREATE TRIGGER event_orientation_capacity_update
BEFORE UPDATE OF type, includes_orientation, spots, min_medic_spots, min_new_volunteer_spots, max_new_volunteers, unregister_minutes, starts_at, meeting_point, meeting_point_url, open, hidden ON event
BEGIN
  SELECT RAISE(ABORT, 'event_invalid_unregister_minutes') WHERE
    typeof(NEW.unregister_minutes) != 'integer' OR NEW.unregister_minutes NOT BETWEEN 0 AND 10080;
  SELECT RAISE(ABORT, 'event_invalid_limits') WHERE
    typeof(NEW.min_medic_spots) != 'integer' OR NEW.min_medic_spots NOT BETWEEN 0 AND 100
    OR typeof(NEW.min_new_volunteer_spots) != 'integer' OR NEW.min_new_volunteer_spots NOT BETWEEN 0 AND 100
    OR typeof(NEW.max_new_volunteers) != 'integer' OR NEW.max_new_volunteers NOT BETWEEN NEW.min_new_volunteer_spots AND 100;
  SELECT RAISE(ABORT, 'event_minimum_capacity') WHERE NEW.cancelled_at IS NULL AND NEW.spots < NEW.min_medic_spots
    + CASE WHEN coalesce(NEW.includes_orientation, NEW.type = 'orientation') THEN NEW.min_new_volunteer_spots ELSE 0 END;
END;
--> statement-breakpoint
CREATE TRIGGER patrol_series_orientation_capacity_insert
BEFORE INSERT ON patrol_series
BEGIN
  SELECT RAISE(ABORT, 'event_invalid_unregister_minutes') WHERE
    typeof(NEW.unregister_minutes) != 'integer' OR NEW.unregister_minutes NOT BETWEEN 0 AND 10080;
  SELECT RAISE(ABORT, 'event_invalid_limits') WHERE
    typeof(NEW.min_medic_spots) != 'integer' OR NEW.min_medic_spots NOT BETWEEN 0 AND 100
    OR typeof(NEW.min_new_volunteer_spots) != 'integer' OR NEW.min_new_volunteer_spots NOT BETWEEN 0 AND 100
    OR typeof(NEW.max_new_volunteers) != 'integer' OR NEW.max_new_volunteers NOT BETWEEN NEW.min_new_volunteer_spots AND 100;
  SELECT RAISE(ABORT, 'event_minimum_capacity') WHERE NEW.spots < NEW.min_medic_spots
    + CASE WHEN NEW.includes_orientation = 1 THEN NEW.min_new_volunteer_spots ELSE 0 END;
END;
--> statement-breakpoint
CREATE TRIGGER patrol_series_orientation_capacity_update
BEFORE UPDATE OF includes_orientation, spots, min_medic_spots, min_new_volunteer_spots, max_new_volunteers, unregister_minutes, meeting_point, meeting_point_url, open, hidden, end_date ON patrol_series
BEGIN
  SELECT RAISE(ABORT, 'event_invalid_unregister_minutes') WHERE
    typeof(NEW.unregister_minutes) != 'integer' OR NEW.unregister_minutes NOT BETWEEN 0 AND 10080;
  SELECT RAISE(ABORT, 'event_invalid_limits') WHERE
    typeof(NEW.min_medic_spots) != 'integer' OR NEW.min_medic_spots NOT BETWEEN 0 AND 100
    OR typeof(NEW.min_new_volunteer_spots) != 'integer' OR NEW.min_new_volunteer_spots NOT BETWEEN 0 AND 100
    OR typeof(NEW.max_new_volunteers) != 'integer' OR NEW.max_new_volunteers NOT BETWEEN NEW.min_new_volunteer_spots AND 100;
  SELECT RAISE(ABORT, 'event_minimum_capacity') WHERE NEW.spots < NEW.min_medic_spots
    + CASE WHEN NEW.includes_orientation = 1 THEN NEW.min_new_volunteer_spots ELSE 0 END;
END;
--> statement-breakpoint
CREATE TRIGGER patrol_template_orientation_capacity_insert
BEFORE INSERT ON patrol_series_template
BEGIN
  SELECT RAISE(ABORT, 'event_invalid_unregister_minutes') WHERE
    typeof(NEW.unregister_minutes) != 'integer' OR NEW.unregister_minutes NOT BETWEEN 0 AND 10080;
  SELECT RAISE(ABORT, 'event_invalid_limits') WHERE
    typeof(NEW.min_medic_spots) != 'integer' OR NEW.min_medic_spots NOT BETWEEN 0 AND 100
    OR typeof(NEW.min_new_volunteer_spots) != 'integer' OR NEW.min_new_volunteer_spots NOT BETWEEN 0 AND 100
    OR typeof(NEW.max_new_volunteers) != 'integer' OR NEW.max_new_volunteers NOT BETWEEN NEW.min_new_volunteer_spots AND 100;
  SELECT RAISE(ABORT, 'event_minimum_capacity') WHERE NEW.spots < NEW.min_medic_spots
    + CASE WHEN NEW.includes_orientation = 1 THEN NEW.min_new_volunteer_spots ELSE 0 END;
END;
--> statement-breakpoint
CREATE TRIGGER patrol_template_orientation_capacity_update
BEFORE UPDATE ON patrol_series_template
BEGIN
  SELECT RAISE(ABORT, 'event_invalid_unregister_minutes') WHERE
    typeof(NEW.unregister_minutes) != 'integer' OR NEW.unregister_minutes NOT BETWEEN 0 AND 10080;
  SELECT RAISE(ABORT, 'event_invalid_limits') WHERE
    typeof(NEW.min_medic_spots) != 'integer' OR NEW.min_medic_spots NOT BETWEEN 0 AND 100
    OR typeof(NEW.min_new_volunteer_spots) != 'integer' OR NEW.min_new_volunteer_spots NOT BETWEEN 0 AND 100
    OR typeof(NEW.max_new_volunteers) != 'integer' OR NEW.max_new_volunteers NOT BETWEEN NEW.min_new_volunteer_spots AND 100;
  SELECT RAISE(ABORT, 'event_minimum_capacity') WHERE NEW.spots < NEW.min_medic_spots
    + CASE WHEN NEW.includes_orientation = 1 THEN NEW.min_new_volunteer_spots ELSE 0 END;
END;
--> statement-breakpoint
CREATE TRIGGER event_orientation_update
BEFORE UPDATE OF type, includes_orientation, spots, min_medic_spots, min_new_volunteer_spots, max_new_volunteers ON event
WHEN NEW.spots IS NOT OLD.spots OR NEW.min_medic_spots IS NOT OLD.min_medic_spots
  OR NEW.min_new_volunteer_spots IS NOT OLD.min_new_volunteer_spots OR NEW.max_new_volunteers IS NOT OLD.max_new_volunteers
  OR coalesce(NEW.includes_orientation, NEW.type = 'orientation')
  IS NOT coalesce(OLD.includes_orientation, OLD.type = 'orientation')
BEGIN
  SELECT RAISE(ABORT, 'orientation_edit_conflict')
  FROM (
    SELECT count(*) AS total,
      coalesce(sum(CASE WHEN s.user_id IS NULL THEN s.manual_medic = 1 AND s.manual_new = 0 ELSE EXISTS (SELECT 1 FROM profile p JOIN volunteer_status v ON v.user_id = p.user_id
        WHERE p.user_id = s.user_id AND v.registration_approved = 1 AND v.patrol_approved = 1
          AND EXISTS (SELECT 1 FROM json_each(p.teams) WHERE value = 'medic')
          AND p.medical_certification_issued IS NOT NULL AND json_array_length(p.medical_certifications)=1
          AND (p.medical_certification_until > max(CAST(round((julianday('now') - 2440587.5) * 86400000) AS INTEGER), NEW.starts_at)
            OR (p.medical_certification_expiry IS NULL AND json_extract(p.medical_certifications,'$[0]')='other' AND length(trim(p.training_experience))>0))) END), 0) AS medics,
      coalesce(sum(CASE WHEN s.user_id IS NULL THEN s.manual_new ELSE NOT EXISTS (SELECT 1 FROM volunteer_status v WHERE v.user_id = s.user_id AND v.patrol_approved = 1) END), 0) AS new_volunteers
    FROM signup s WHERE s.event_id = OLD.id AND s.status = 'confirmed'
  ) counts
  WHERE counts.total + max(0, NEW.min_medic_spots - counts.medics)
      + CASE WHEN coalesce(NEW.includes_orientation, NEW.type = 'orientation') THEN max(0, NEW.min_new_volunteer_spots - counts.new_volunteers) ELSE 0 END > NEW.spots
    OR (coalesce(NEW.includes_orientation, NEW.type = 'orientation') AND counts.new_volunteers > NEW.max_new_volunteers);
  SELECT RAISE(ABORT, 'orientation_edit_conflict')
  WHERE NOT coalesce(NEW.includes_orientation, NEW.type = 'orientation')
    AND coalesce(OLD.includes_orientation, OLD.type = 'orientation') AND (
      EXISTS (SELECT 1 FROM signup s
        WHERE s.event_id = OLD.id AND s.status = 'confirmed'
          AND (CASE WHEN s.user_id IS NULL THEN s.manual_new ELSE NOT EXISTS (SELECT 1 FROM volunteer_status v WHERE v.user_id = s.user_id AND v.patrol_approved = 1) END))
    );
END;
--> statement-breakpoint

CREATE TRIGGER approval_organizer_insert
BEFORE INSERT ON volunteer_status WHEN NEW.patrol_approved = 1
BEGIN
  SELECT RAISE(ABORT, 'approval_requires_organizer')
  WHERE NOT EXISTS (SELECT 1 FROM user WHERE id = NEW.approved_by AND role = 'organizer');
END;
--> statement-breakpoint
CREATE TRIGGER approval_organizer_update
BEFORE UPDATE OF patrol_approved, approved_by ON volunteer_status WHEN NEW.patrol_approved = 1
BEGIN
  SELECT RAISE(ABORT, 'approval_requires_organizer')
  WHERE NOT EXISTS (SELECT 1 FROM user WHERE id = NEW.approved_by AND role = 'organizer');
END;
--> statement-breakpoint

-- Existing spots survive hiding/closing. Organizers may also record historical
-- attendance on hidden events; cancelled/deleted events remain unavailable.
CREATE TRIGGER signup_visible_insert BEFORE INSERT ON signup WHEN NEW.status = 'confirmed'
BEGIN
  SELECT RAISE(ABORT, 'signup_not_eligible') WHERE EXISTS (
    SELECT 1 FROM event e WHERE e.id = NEW.event_id AND (
      (e.hidden = 1 AND e.starts_at > CAST(round((julianday('now') - 2440587.5) * 86400000) AS INTEGER))
      OR e.cancelled_at IS NOT NULL
      OR EXISTS (SELECT 1 FROM event_audit a WHERE a.event_id = e.id AND a.action = 'deleted')
      OR EXISTS (SELECT 1 FROM patrol_series_audit a WHERE a.series_id = e.series_id AND a.action = 'deleted')
    )
  );
END;
--> statement-breakpoint
CREATE TRIGGER signup_visible_update BEFORE UPDATE OF status, event_id, user_id, manual_medic, manual_new ON signup WHEN NEW.status = 'confirmed'
BEGIN
  SELECT RAISE(ABORT, 'signup_not_eligible') WHERE EXISTS (
    SELECT 1 FROM event WHERE id = NEW.event_id AND (hidden = 1 OR cancelled_at IS NOT NULL)
  );
END;
--> statement-breakpoint

-- Preserve at least one active organizer.
CREATE TRIGGER keep_last_organizer BEFORE UPDATE OF role ON user
WHEN OLD.role = 'organizer' AND NEW.role != 'organizer'
BEGIN
  SELECT RAISE(ABORT, 'last_organizer') WHERE (SELECT count(*) FROM user WHERE role = 'organizer') <= 1;
  SELECT RAISE(ABORT, 'last_organizer') WHERE NOT EXISTS (
    SELECT 1 FROM user u JOIN volunteer_status v ON v.user_id=u.id
    WHERE u.id != OLD.id AND u.role='organizer' AND v.active=1
  );
END;
--> statement-breakpoint
CREATE TRIGGER keep_last_active_organizer BEFORE UPDATE OF active ON volunteer_status
WHEN OLD.active = 1 AND NEW.active = 0 AND EXISTS (SELECT 1 FROM user WHERE id = OLD.user_id AND role = 'organizer')
BEGIN
  SELECT RAISE(ABORT, 'last_organizer') WHERE (
    SELECT count(*) FROM user u JOIN volunteer_status v ON v.user_id = u.id WHERE u.role = 'organizer' AND v.active = 1
  ) <= 1;
END;
--> statement-breakpoint

-- One-time organizer bootstrap: verified email and active registration, no mandatory 2FA.
CREATE TRIGGER bootstrap_first_organizer BEFORE INSERT ON organizer_bootstrap
BEGIN
  SELECT RAISE(ABORT, 'organizer_already_exists') WHERE EXISTS (SELECT 1 FROM user WHERE role='organizer');
  SELECT RAISE(ABORT, 'organizer_not_ready') WHERE NOT EXISTS (
    SELECT 1 FROM user u JOIN profile p ON p.user_id=u.id JOIN volunteer_status v ON v.user_id=u.id
    WHERE u.id=NEW.user_id AND u.email_verified=1 AND v.active=1
  );
END;
--> statement-breakpoint
CREATE TRIGGER bootstrap_first_organizer_apply AFTER INSERT ON organizer_bootstrap
BEGIN
  UPDATE user SET role='organizer',updated_at=NEW.created_at WHERE id=NEW.user_id;
  INSERT INTO audit_log(id,actor_id,subject_id,action,changed_fields,created_at)
    VALUES(lower(hex(randomblob(16))),NEW.user_id,NEW.user_id,'role_changed','["role"]',NEW.created_at);
  DELETE FROM session WHERE user_id=NEW.user_id;
END;
--> statement-breakpoint

-- A missing legacy snapshot must stay missing; current answers are not originals.
CREATE TRIGGER submitted_application_immutable
BEFORE UPDATE OF submitted_application ON profile
WHEN NEW.submitted_application IS NOT OLD.submitted_application
BEGIN
  SELECT RAISE(ABORT, 'submitted_application_immutable');
END;
--> statement-breakpoint

-- Never rebuild a request or promote a preview/local intent into real mail.
CREATE TRIGGER application_submission_notification_immutable
BEFORE UPDATE OF id, operation_id, user_id, recipient, revision_key, mode, payload, created_at ON application_submission_notification
WHEN NEW.id IS NOT OLD.id OR NEW.operation_id IS NOT OLD.operation_id
  OR NEW.user_id IS NOT OLD.user_id OR NEW.recipient IS NOT OLD.recipient OR NEW.revision_key IS NOT OLD.revision_key
  OR NEW.mode IS NOT OLD.mode OR NEW.payload IS NOT OLD.payload
  OR NEW.created_at IS NOT OLD.created_at
BEGIN
  SELECT RAISE(ABORT, 'application_submission_notification_immutable');
END;
--> statement-breakpoint

CREATE TRIGGER discord_required_on_submission AFTER INSERT ON profile
BEGIN
  INSERT OR IGNORE INTO discord_requirement (user_id) VALUES (NEW.user_id);
END;
--> statement-breakpoint
CREATE TRIGGER discord_status_changed AFTER UPDATE OF active, registration_approved, patrol_approved ON volunteer_status
BEGIN
  UPDATE discord_link SET version=version+1, next_attempt_at=0 WHERE user_id=NEW.user_id;
END;
--> statement-breakpoint
CREATE TRIGGER discord_status_created AFTER INSERT ON volunteer_status
BEGIN
  UPDATE discord_link SET version=version+1, next_attempt_at=0 WHERE user_id=NEW.user_id;
END;
--> statement-breakpoint
CREATE TRIGGER discord_status_deleted AFTER DELETE ON volunteer_status
BEGIN
  UPDATE discord_link SET version=version+1, next_attempt_at=0 WHERE user_id=OLD.user_id;
END;
--> statement-breakpoint
CREATE TRIGGER discord_role_changed AFTER UPDATE OF role ON user
BEGIN
  UPDATE discord_link SET version=version+1, next_attempt_at=0 WHERE user_id=NEW.id;
END;
--> statement-breakpoint
CREATE TRIGGER discord_team_changed AFTER UPDATE OF teams, medical_certification_issued, medical_certification_until ON profile
BEGIN
  UPDATE discord_link SET version=version+1, next_attempt_at=0 WHERE user_id=NEW.user_id;
END;
--> statement-breakpoint
CREATE TRIGGER discord_profile_deleted AFTER DELETE ON profile
BEGIN
  UPDATE discord_link SET version=version+1, next_attempt_at=0 WHERE user_id=OLD.user_id;
END;
--> statement-breakpoint
-- Reauthorization may refresh consent/tokens, but never silently swap identities.
CREATE TRIGGER discord_identity_immutable BEFORE UPDATE OF user_id, discord_id, guild_id ON discord_link
WHEN NEW.user_id IS NOT OLD.user_id OR NEW.discord_id IS NOT OLD.discord_id OR NEW.guild_id IS NOT OLD.guild_id
BEGIN
  SELECT RAISE(ABORT, 'discord_identity_immutable');
END;
--> statement-breakpoint

-- Delete sign-in access atomically, without destroying records subject to the
-- privacy policy's decision-record/legal-hold retention. Existing organizer
-- demotion protection also applies to the initiating UPDATE of user.role.
CREATE TRIGGER account_deleted AFTER UPDATE OF deleted_at ON user
WHEN OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL
BEGIN
  DELETE FROM session WHERE user_id=NEW.id;
  DELETE FROM account WHERE user_id=NEW.id;
  DELETE FROM two_factor WHERE user_id=NEW.id;
  DELETE FROM verification WHERE value=NEW.id
    OR identifier='sign-in-otp-' || lower(OLD.email)
    OR instr(identifier, 'change-email-otp-' || lower(OLD.email) || '-')=1;
  DELETE FROM application_draft WHERE user_id=NEW.id;
  DELETE FROM application_draft_generation WHERE user_id=NEW.id;
  DELETE FROM discord_oauth WHERE user_id=NEW.id;
  UPDATE volunteer_status SET active=0,updated_at=NEW.deleted_at WHERE user_id=NEW.id;
  UPDATE signup SET status='cancelled',updated_at=NEW.deleted_at
    WHERE user_id=NEW.id AND status='confirmed'
      AND event_id IN (SELECT id FROM event WHERE starts_at>NEW.deleted_at);
  -- Frozen batches cannot be edited/regrouped safely after a possible send.
  -- Stop the whole affected batch; never resend it with a new payload/key.
  UPDATE event_notification_batch SET status='cancelled',lease_token=NULL,lease_until=NULL
    WHERE status IN ('pending','sending') AND id IN
      (SELECT batch_id FROM event_notification WHERE user_id=NEW.id);
  DELETE FROM event_notification WHERE user_id=NEW.id AND batch_id IS NULL AND status='pending';
  UPDATE application_submission_notification SET status='expired',lease_token=NULL,lease_until=NULL
    WHERE user_id=NEW.id AND status IN ('pending','sending');
  UPDATE medic_certification_notification SET status='cancelled',delivery_payload=NULL,lease_token=NULL,lease_until=NULL
    WHERE user_id=NEW.id AND status IN ('pending','sending');
  -- Retain only the identity needed for durable managed-role removal. The sync
  -- worker discards this link once roles are removed (or membership is absent).
  UPDATE discord_link SET username='Deleted account',join_token=NULL,token_expires_at=NULL,
    observed_roles=NULL,checked_at=NULL,version=version+1,next_attempt_at=0 WHERE user_id=NEW.id;
END;
--> statement-breakpoint
CREATE TRIGGER deleted_account_immutable BEFORE UPDATE ON user WHEN OLD.deleted_at IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'account_deleted');
END;
--> statement-breakpoint
CREATE TRIGGER deleted_account_no_session BEFORE INSERT ON session
WHEN EXISTS (SELECT 1 FROM user WHERE id=NEW.user_id AND deleted_at IS NOT NULL)
BEGIN
  SELECT RAISE(ABORT, 'account_deleted');
END;
--> statement-breakpoint
CREATE TRIGGER deleted_account_no_reactivation BEFORE UPDATE OF active ON volunteer_status
WHEN NEW.active=1 AND EXISTS (SELECT 1 FROM user WHERE id=NEW.user_id AND deleted_at IS NOT NULL)
BEGIN
  SELECT RAISE(ABORT, 'account_deleted');
END;
