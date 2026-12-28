// Reads and writes the repository. Every save is one commit, even with an image.
export const DEFAULTS = { repo: "SaschaUlreich/dredged", branch: "main", api: "https://api.github.com" };

export async function settings() {
  const stored = await chrome.storage.local.get(["token", "repo", "branch", "api"]);
  return { ...DEFAULTS, ...stored };
}

class GitHubError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const EXPLAIN = {
  401: "GitHub does not accept the token. It may have expired.",
  403: "The token may not write to this repository. It needs “Contents: Read and write”.",
  404: "Repository not found, or the token has no access to it.",
};

export class Repo {
  constructor({ token, repo, branch, api }) {
    Object.assign(this, { token, repo, branch, api });
  }

  async call(path, { method = "GET", body, raw = false } = {}) {
    let res;
    try {
      res = await fetch(`${this.api}/repos/${this.repo}${path}`, {
        method,
        cache: "no-store",
        headers: {
          accept: raw ? "application/vnd.github.raw+json" : "application/vnd.github+json",
          authorization: `Bearer ${this.token}`,
          "x-github-api-version": "2022-11-28",
        },
        body: body && JSON.stringify(body),
      });
    } catch {
      throw new GitHubError(0, "GitHub cannot be reached. Are you online?");
    }
    if (!res.ok) throw new GitHubError(res.status, EXPLAIN[res.status] ?? `GitHub answered with ${res.status}.`);
    return raw ? res.text() : res.json();
  }

  async read(path, ref = this.branch) {
    return JSON.parse(await this.call(`/contents/${path}?ref=${encodeURIComponent(ref)}`, { raw: true }));
  }

  // Proves that the token can write without changing anything in the repository.
  async test() {
    await this.call(`/git/ref/heads/${this.branch}`);
    await this.call("/git/blobs", { method: "POST", body: { content: "dredged", encoding: "utf-8" } });
  }

  // change(read) returns { message, files: [{ path, json } | { path, base64 }] }.
  // It runs again on the newest state if someone else saved in between.
  async commit(change) {
    for (let attempt = 1; ; attempt++) {
      const head = (await this.call(`/git/ref/heads/${this.branch}`)).object.sha;
      const base = (await this.call(`/git/commits/${head}`)).tree.sha;
      const { message, files } = await change((path) => this.read(path, head));

      const tree = await Promise.all(
        files.map(async ({ path, json, base64 }) => {
          const entry = { path, mode: "100644", type: "blob" };
          if (json) return { ...entry, content: `${JSON.stringify(json, null, 2)}\n` };
          const blob = await this.call("/git/blobs", { method: "POST", body: { content: base64, encoding: "base64" } });
          return { ...entry, sha: blob.sha };
        }),
      );
      const { sha } = await this.call("/git/trees", { method: "POST", body: { base_tree: base, tree } });
      const commit = await this.call("/git/commits", { method: "POST", body: { message, tree: sha, parents: [head] } });
      try {
        await this.call(`/git/refs/heads/${this.branch}`, { method: "PATCH", body: { sha: commit.sha } });
        return;
      } catch (error) {
        if (![409, 422].includes(error.status) || attempt >= 4) throw error;
        await new Promise((done) => setTimeout(done, 400 * attempt));
      }
    }
  }
}
