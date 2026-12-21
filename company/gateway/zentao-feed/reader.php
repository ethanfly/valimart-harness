<?php
declare(strict_types=1);

// Private CLI worker. Only the Node adapter is a public interface.
if (PHP_SAPI !== 'cli') { http_response_code(404); exit; }

function assignedTaskIds(PDO $db, string $recipientAccount): array
{
    // Use the assignedTo index predicate plus an exact comparison independent of collation.
    // The extra row lets the adapter detect overflow. Keep this limit in sync with index.mjs.
    $q = $db->prepare(<<<'SQL'
        SELECT id FROM zt_task
        WHERE assignedTo = ? AND CAST(assignedTo AS BINARY) = CAST(? AS BINARY)
          AND deleted = 0 AND id > 0
        ORDER BY id
        LIMIT 10001
        SQL);
    $q->execute([$recipientAccount, $recipientAccount]);
    return array_map('intval', $q->fetchAll(PDO::FETCH_COLUMN));
}

function assignmentEvents(PDO $db, array $r): array
{
    $account = $r['recipientAccount'];
    $head = $db->prepare('SELECT seq FROM huilima_assignment_head WHERE recipient = ?');
    $head->execute([$account]);
    $through = (int)$head->fetchColumn();
    $after = $r['after'];
    if ($after === null) return ['events' => [], 'cursor' => $through];
    if (!is_int($after) || $after < 0 || $after > $through) throw new RuntimeException();
    $q = $db->prepare('SELECT seq, task FROM huilima_assignment_event WHERE recipient = ? AND seq > ? ORDER BY seq LIMIT 100');
    $q->execute([$account, $after]);
    $events = [];
    foreach ($q->fetchAll(PDO::FETCH_NUM) as [$seq, $task]) {
        if ((int)$seq !== ++$after) throw new RuntimeException();
        $events[] = [(int)$seq, (int)$task];
    }
    if (count($events) < 100 && $after !== $through) throw new RuntimeException();
    return ['events' => $events, 'cursor' => $after];
}

function head(PDO $db): int
{
    return (int)$db->query('SELECT COALESCE(MAX(id), 0) FROM zt_action')->fetchColumn();
}

function page(PDO $db, array $r, int $head): array
{
    $after = $r['afterActionID'];
    $through = $r['finalizedThrough'];
    $limit = $r['limit'];
    if (!is_int($after) || !is_int($through) || !is_int($limit) || $after < 0 || $through < $after ||
        $through > $head || $limit < 1 || $limit > 200) throw new RuntimeException();

    // Limit ACTIONS before looking for history. Collapsing after LIMIT on joined rows
    // would split an action and could accept one side of contradictory evidence.
    $sql = <<<'SQL'
        SELECT p.id, p.objectID,
               (p.eligible AND p.objectID > 0 AND
                 CASE COUNT(h.action)
                   WHEN 0 THEN p.isAssigned AND p.extraMatches
                   WHEN 1 THEN (NOT p.isAssigned OR p.extraMatches) AND
                     MAX(BINARY h.field = 'assignedTo' AND BINARY h.`new` = ? AND BINARY h.`old` <> BINARY h.`new`)
                   ELSE FALSE
                 END) AS matched
        FROM (
            SELECT id, objectID,
                   (BINARY objectType = 'task' AND LENGTH(action) > 0 AND BINARY action = BINARY LOWER(TRIM(action))) AS eligible,
                   BINARY action = 'assigned' AS isAssigned, BINARY extra = ? AS extraMatches
            FROM zt_action WHERE id > ? AND id <= ? ORDER BY id LIMIT ?
        ) p
        LEFT JOIN zt_history h ON p.eligible AND h.action = p.id AND LOWER(TRIM(h.field)) = 'assignedto'
        GROUP BY p.id, p.objectID, p.eligible, p.isAssigned, p.extraMatches
        ORDER BY p.id
        SQL;
    $q = $db->prepare($sql);
    $q->bindValue(1, $r['recipientAccount'], PDO::PARAM_STR);
    $q->bindValue(2, $r['recipientAccount'], PDO::PARAM_STR);
    $q->bindValue(3, $after, PDO::PARAM_INT);
    $q->bindValue(4, $through, PDO::PARAM_INT);
    $q->bindValue(5, $limit, PDO::PARAM_INT);
    $q->execute();
    $rows = $q->fetchAll(PDO::FETCH_ASSOC);
    $events = [];
    foreach ($rows as $row) {
        if ((int)$row['matched'] === 1) $events[] = [(int)$row['id'], (int)$row['objectID']];
    }
    // A short window exhausts the sealed prefix, including holes after the last row.
    return ['events' => $events, 'nextCursor' => count($rows) < $limit ? $through : (int)end($rows)['id']];
}

try {
    $r = json_decode(stream_get_contents(STDIN, 16384), true, 16, JSON_THROW_ON_ERROR);
    $c = $r['config'];
    if (!preg_match('/\A[A-Za-z0-9_]{1,64}\z/', $c['database']) || !is_int($c['port']) ||
        $c['port'] < 1 || $c['port'] > 65535) throw new RuntimeException();
    $db = new PDO('mysql:host=127.0.0.1;port=' . $c['port'] . ';dbname=' . $c['database'] . ';charset=utf8mb4',
        $c['user'], $c['password'], [PDO::ATTR_EMULATE_PREPARES => false, PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
                                     PDO::ATTR_TIMEOUT => 4]);
    $db->exec('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    $db->exec('START TRANSACTION READ ONLY');
    $result = match ($r['op']) {
        'events' => assignmentEvents($db, $r),
        'snapshot' => assignedTaskIds($db, $r['recipientAccount']),
        'head' => head($db),
        'page' => page($db, $r, head($db)),
        default => throw new RuntimeException(),
    };
    $db->commit();
    echo json_encode($result, JSON_THROW_ON_ERROR);
} catch (Throwable $ignored) {
    // Closing PDO rolls back an open transaction. No SQL, rows, host or secrets to stderr/stdout.
    exit(1);
}
