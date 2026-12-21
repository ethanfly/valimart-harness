-- Install in the ZenTao schema during a maintenance window, using its DBA account.
CREATE TABLE IF NOT EXISTS huilima_assignment_head (
    recipient VARBINARY(30) NOT NULL PRIMARY KEY,
    seq BIGINT UNSIGNED NOT NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS huilima_assignment_event (
    recipient VARBINARY(30) NOT NULL,
    seq BIGINT UNSIGNED NOT NULL,
    task INT UNSIGNED NOT NULL,
    PRIMARY KEY (recipient, seq)
) ENGINE=InnoDB;

DELIMITER $$
CREATE PROCEDURE huilima_record_assignment(IN recipient_account VARCHAR(30) CHARACTER SET utf8mb4, IN task_id INT UNSIGNED)
MODIFIES SQL DATA
SQL SECURITY DEFINER
BEGIN
    IF REGEXP_LIKE(recipient_account, '^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,28}[A-Za-z0-9_-]$', 'c')
        AND LOWER(recipient_account) NOT IN ('closed','guest','system','ditto') THEN
        INSERT INTO huilima_assignment_head (recipient, seq) VALUES (recipient_account, 1)
        ON DUPLICATE KEY UPDATE seq = seq + 1;
        INSERT INTO huilima_assignment_event (recipient, seq, task)
        SELECT recipient_account, seq, task_id FROM huilima_assignment_head WHERE recipient = CAST(recipient_account AS BINARY);
    END IF;
END$$

CREATE TRIGGER huilima_assignment_insert AFTER INSERT ON zt_task
FOR EACH ROW
BEGIN
    IF NEW.deleted = 0 THEN
        CALL huilima_record_assignment(NEW.assignedTo, NEW.id);
    END IF;
END$$

CREATE TRIGGER huilima_assignment_update AFTER UPDATE ON zt_task
FOR EACH ROW
BEGIN
    IF NEW.deleted = 0 AND (OLD.deleted <> 0 OR BINARY OLD.assignedTo <> BINARY NEW.assignedTo) THEN
        CALL huilima_record_assignment(NEW.assignedTo, NEW.id);
    END IF;
END$$
DELIMITER ;
