"use strict";
const showReview = CodexHandoff.bind(document);
const archive = document.getElementById("archive"),
  custom = document.getElementById("custom");
function updateRequest() {
  const problem = document.getElementById("problem");
  problem.hidden = true;
  document.getElementById("handoff").hidden = true;
  if (!archive.files.length) return;
  try {
    showReview(archive.files[0].name, custom.checked);
  } catch {
    problem.textContent = "Choose a Toolkit ZIP with its original CONTINUE_ filename.";
    problem.hidden = false;
  }
}
archive.onchange = custom.onchange = updateRequest;
