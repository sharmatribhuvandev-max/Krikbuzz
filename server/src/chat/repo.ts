import { pool } from '../db/pool.js';

export interface ChatMessageView {
  id: number;
  matchId: string;
  userId: number;
  name: string;
  text: string;
  createdAt: string;
}

interface Row {
  id: string;
  match_id: string;
  user_id: string;
  name: string;
  text: string;
  created_at: Date;
}

const toView = (r: Row): ChatMessageView => ({
  id: Number(r.id),
  matchId: r.match_id,
  userId: Number(r.user_id),
  name: r.name,
  text: r.text,
  createdAt: r.created_at.toISOString(),
});

export async function saveMessage(input: {
  matchId: string;
  userId: number;
  text: string;
  status: 'visible' | 'blocked';
  moderation?: string | null;
}): Promise<ChatMessageView> {
  const { rows } = await pool.query<Row>(
    `WITH m AS (
       INSERT INTO chat_messages (match_id, user_id, text, status, moderation)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, match_id, user_id, text, created_at
     )
     SELECT m.*, u.name FROM m JOIN users u ON u.id = m.user_id`,
    [input.matchId, input.userId, input.text, input.status, input.moderation ?? null],
  );
  return toView(rows[0]);
}

/** Visible messages, newest `limit` before `beforeId`, returned oldest first. */
export async function recentMessages(matchId: string, limit: number, beforeId?: number): Promise<ChatMessageView[]> {
  const { rows } = await pool.query<Row>(
    `SELECT c.id, c.match_id, c.user_id, u.name, c.text, c.created_at
       FROM chat_messages c JOIN users u ON u.id = c.user_id
      WHERE c.match_id = $1 AND c.status = 'visible' AND ($3::bigint IS NULL OR c.id < $3)
      ORDER BY c.id DESC
      LIMIT $2`,
    [matchId, limit, beforeId ?? null],
  );
  return rows.map(toView).reverse();
}

export async function deleteMessage(matchId: string, id: number): Promise<boolean> {
  const res = await pool.query(
    `UPDATE chat_messages SET status = 'deleted' WHERE match_id = $1 AND id = $2 AND status = 'visible'`,
    [matchId, id],
  );
  return (res.rowCount ?? 0) > 0;
}
