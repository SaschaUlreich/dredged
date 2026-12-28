import { Repo, settings } from "./github.js";

const form = document.querySelector("form");
const status = document.querySelector(".status");
const repo = document.getElementById("repo");
const token = document.getElementById("token");

const say = (text, kind = "info") => {
  status.textContent = text;
  status.dataset.kind = kind;
};

const stored = await settings();
repo.value = stored.repo;
if (stored.token) {
  token.required = false;
  token.placeholder = "Saved. Enter a new one to replace it.";
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const config = { ...stored, repo: repo.value.trim(), token: token.value.trim() || stored.token };
  say("Checking …");
  try {
    await new Repo(config).test();
    await chrome.storage.local.set({ repo: config.repo, token: config.token });
    stored.token = config.token;
    token.value = "";
    token.required = false;
    token.placeholder = "Saved. Enter a new one to replace it.";
    say("Connected. Open any page and click the Dredged icon.");
  } catch (error) {
    say(error.message, "error");
  }
});
