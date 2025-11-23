require('dotenv').config();
const express = require('express');
const bodyParser = require('body-parser');
const cors = require('cors');
const axios = require('axios');
const { Pool } = require('pg');

const app = express();
app.use(cors());
app.use(bodyParser.json());

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DB_SSL === 'true' ? { rejectUnauthorized: false } : false
});

async function query(text, params) {
  const client = await pool.connect();
  try {
    const res = await client.query(text, params);
    return res;
  } finally {
    client.release();
  }
}

// POST /daily-checkin
app.post('/daily-checkin', async (req, res) => {
  const { student_id, quiz_score, focus_minutes } = req.body;
  if (!student_id || quiz_score === undefined || focus_minutes === undefined) {
    return res.status(400).json({ error: 'student_id, quiz_score and focus_minutes required' });
  }

  try {
    await query(
      `INSERT INTO daily_logs (student_id, quiz_score, focus_minutes) VALUES ($1, $2, $3)`,
      [student_id, quiz_score, focus_minutes]
    );

    if (quiz_score > 7 && focus_minutes > 60) {
      await query(`UPDATE students SET status = 'Active' WHERE id = $1`, [student_id]);
      return res.json({ status: 'On Track' });
    } else {
      await query(`UPDATE students SET status = 'Needs Intervention' WHERE id = $1`, [student_id]);

      const n8nWebhook = process.env.N8N_WEBHOOK_URL;
      if (n8nWebhook) {
        axios.post(n8nWebhook, { student_id, quiz_score, focus_minutes }).catch(e => {
          console.error('Failed to call n8n webhook', e.message || e);
        });
      }

      return res.json({ status: 'Pending Mentor Review' });
    }
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /assign-intervention
app.post('/assign-intervention', async (req, res) => {
  const { student_id, task, assigned_by } = req.body;
  if (!student_id || !task) return res.status(400).json({ error: 'student_id and task required' });

  try {
    await query(
      `INSERT INTO interventions (student_id, task, assigned_by) VALUES ($1, $2, $3)`,
      [student_id, task, assigned_by || 'mentor']
    );
    await query(`UPDATE students SET status = 'Remedial' WHERE id = $1`, [student_id]);
    return res.json({ success: true });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// GET /student/:id
app.get('/student/:id', async (req, res) => {
  const id = req.params.id;
  try {
    const student = (await query(`SELECT id, name, status FROM students WHERE id = $1`, [id])).rows[0];
    if (!student) return res.status(404).json({ error: 'Student not found' });

    const intervention = (await query(
      `SELECT id, task, assigned_at, completed_at FROM interventions WHERE student_id = $1 ORDER BY assigned_at DESC LIMIT 1`,
      [id]
    )).rows[0];

    return res.json({ student, intervention: intervention || null });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

const port = process.env.PORT || 4000;
app.listen(port, () => {
  console.log(`Server started on port ${port}`);
});
app.get("/", (req, res) => {
  res.send("Backend running successfully!");
});

