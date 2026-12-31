// Cloudflare Worker: saves test results to results.json in the GitHub repo.
// Add two secrets in Cloudflare (never in this file): GITHUB_TOKEN and ADMIN_PASSWORD.

const REPO = "Thisaru2001/ROYS_GAME";
const BRANCH = "data";      // Not main, so a new score does not rebuild the website
const FILE = "results.json";
const SITE = "https://thisaru2001.github.io";
const KEEP = 3000;          // Newest results in the file. Older ones stay in the git history.
const AUTHOR = { name: "Thisaru2001", email: "223079692+Thisaru2001@users.noreply.github.com" };

export default {
  async fetch(request, env) {
    const site = env.SITE || SITE;
    const headers = {
      "Access-Control-Allow-Origin": site,
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Authorization, Content-Type",
      "Cache-Control": "no-store",
      "Vary": "Origin"
    };
    const reply = (status, body) => Response.json(body, { status, headers });

    try {
      if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
      if (request.method === "GET") {
        if (!await isAdmin(request, env)) return reply(401, { error: "Wrong password" });
        return reply(200, { results: (await readFile(env)).results });
      }
      if (request.method === "POST") {
        if (request.headers.get("Origin") !== site) return reply(403, { error: "Not allowed" });
        const text = await request.text();
        const result = text.length <= 1000 ? checkResult(text) : null;
        if (!result) return reply(400, { error: "Bad result" });
        await addResult(env, result);
        return reply(200, { ok: true });
      }
      return reply(405, { error: "Not allowed" });
    } catch (e) {
      console.error(e);
      return reply(502, { error: "Could not reach the results file" });
    }
  }
};

async function isAdmin(request, env) {
  if (!env.ADMIN_PASSWORD) return false;
  const given = (request.headers.get("Authorization") || "").replace(/^Bearer /, "");
  let typed;
  try { typed = decodeURIComponent(given); } catch (e) { return false; }
  // Compare hashes, so the time taken says nothing about the password.
  const hash = async s => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
  const [a, b] = await Promise.all([hash(typed), hash(env.ADMIN_PASSWORD)]);
  return a.reduce((diff, byte, i) => diff | (byte ^ b[i]), 0) === 0;
}

// Returns a clean result, or null if anything is not possible in the game.
function checkResult(text) {
  let r;
  try { r = JSON.parse(text); } catch (e) { return null; }
  if (!r || typeof r.id !== "string" || !/^[a-z0-9]{8,40}$/.test(r.id) || typeof r.name !== "string") return null;
  const name = r.name.replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim();
  const whole = (n, min, max) => Number.isInteger(n) && n >= min && n <= max;
  if (!name || [...name].length > 20) return null;
  if (!whole(r.minutes, 1, 60) || !whole(r.seconds, 1, r.minutes * 60)) return null;
  if (!whole(r.answered, 0, 20000) || !whole(r.correct, 0, r.answered)) return null;
  return { id: r.id, date: Date.now(), name, minutes: r.minutes, seconds: r.seconds, answered: r.answered, correct: r.correct };
}

function github(env, method, body) {
  const url = `${env.GITHUB_API || "https://api.github.com"}/repos/${REPO}/contents/${FILE}`;
  return fetch(method === "GET" ? `${url}?ref=${BRANCH}` : url, {
    method,
    headers: {
      "Authorization": `Bearer ${env.GITHUB_TOKEN}`,
      "Accept": "application/vnd.github+json",
      "User-Agent": "symbol-code-practice"
    },
    body: body && JSON.stringify(body)
  });
}

async function readFile(env) {
  const response = await github(env, "GET");
  if (!response.ok) throw new Error(`GitHub read: ${response.status}`);
  const file = await response.json();
  const bytes = Uint8Array.from(atob(file.content.replace(/\s/g, "")), c => c.charCodeAt(0));
  const results = JSON.parse(new TextDecoder().decode(bytes));
  // Stop here if the file is damaged, so it is never overwritten.
  if (!Array.isArray(results)) throw new Error("results.json is not a list");
  return { sha: file.sha, results };
}

async function addResult(env, result) {
  for (let attempt = 0; attempt < 6; attempt++) {
    const { sha, results } = await readFile(env);
    if (results.some(r => r.id === result.id)) return; // Sent twice, saved once
    const lines = [...results, result].slice(-KEEP).map(r => JSON.stringify(r));
    let binary = "";
    for (const byte of new TextEncoder().encode(`[\n${lines.join(",\n")}\n]\n`)) binary += String.fromCharCode(byte);
    const response = await github(env, "PUT", {
      message: "Add a test result", content: btoa(binary), sha, branch: BRANCH, author: AUTHOR, committer: AUTHOR
    });
    if (response.ok) return;
    if (response.status !== 409) throw new Error(`GitHub write: ${response.status}`);
    // Another player's result was saved first. Read the new file and try again.
    await new Promise(done => setTimeout(done, 100 + Math.random() * 400 * (attempt + 1)));
  }
  throw new Error("Too many results at once");
}
