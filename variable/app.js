(function () {
  "use strict";

  const PY_KEYWORDS = new Set([
    "def", "return", "if", "elif", "else", "while", "for", "in",
    "break", "continue", "pass", "global", "and", "or", "not",
    "True", "False", "None", "is"
  ]);

  const PY_BUILTINS = new Set([
    "print", "len", "range", "int", "float", "str", "bool",
    "list", "abs", "round", "min", "max", "sum", "type"
  ]);

  function escapeHtml(str) {
    return str
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  }

  /**
   * Single-pass Python syntax highlighter producing safe HTML.
   */
  function highlightPython(code) {
    let out = "";
    let i = 0;
    const n = code.length;
    let expectFnName = false;

    while (i < n) {
      const ch = code[i];

      // Comment
      if (ch === "#") {
        let j = i;
        while (j < n && code[j] !== "\n") j++;
        out += `<span class="tok-com">${escapeHtml(code.slice(i, j))}</span>`;
        i = j;
        continue;
      }

      // f-string prefix or string literal
      if (
        ((ch === "f" || ch === "F") && (code[i + 1] === '"' || code[i + 1] === "'")) ||
        ch === '"' ||
        ch === "'"
      ) {
        let start = i;
        if (ch === "f" || ch === "F") i++;
        const quote = code[i];
        i++;
        while (i < n) {
          if (code[i] === "\\") {
            i += 2;
          } else if (code[i] === quote) {
            i++;
            break;
          } else if (code[i] === "\n") {
            break;
          } else {
            i++;
          }
        }
        out += `<span class="tok-str">${escapeHtml(code.slice(start, i))}</span>`;
        expectFnName = false;
        continue;
      }

      // Numbers
      if (/[0-9]/.test(ch)) {
        let j = i;
        while (j < n && /[0-9.]/.test(code[j])) j++;
        out += `<span class="tok-num">${escapeHtml(code.slice(i, j))}</span>`;
        i = j;
        expectFnName = false;
        continue;
      }

      // Identifiers / Keywords
      if (/[a-zA-Z_]/.test(ch)) {
        let j = i;
        while (j < n && /[a-zA-Z0-9_]/.test(code[j])) j++;
        const word = code.slice(i, j);
        if (expectFnName) {
          out += `<span class="tok-fn">${escapeHtml(word)}</span>`;
          expectFnName = false;
        } else if (PY_KEYWORDS.has(word)) {
          out += `<span class="tok-kw">${escapeHtml(word)}</span>`;
          if (word === "def") expectFnName = true;
        } else if (PY_BUILTINS.has(word)) {
          out += `<span class="tok-bi">${escapeHtml(word)}</span>`;
        } else {
          out += escapeHtml(word);
        }
        i = j;
        continue;
      }

      if (ch === "\n") {
        expectFnName = false;
      }
      out += escapeHtml(ch);
      i++;
    }

    if (code.endsWith("\n")) {
      out += " ";
    }
    return out;
  }

  function renderScopeInspector(container, result) {
    if (!container) return;
    const globalEntries = Object.entries(result.globals || {});
    const destroyedGroups = [];
    for (const ev of result.scopeEvents || []) {
      if (ev.type === "exit" && ev.destroyedLocals && ev.destroyedLocals.length > 0) {
        destroyedGroups.push(`${ev.func}(): ${ev.destroyedLocals.join(", ")}`);
      }
    }

    let html = `<div class="scope-pills">`;
    if (globalEntries.length > 0) {
      globalEntries.forEach(([k, v]) => {
        html += `<span class="scope-pill" title="Active in Global Scope">Global: ${escapeHtml(k)} = ${escapeHtml(v)}</span>`;
      });
    } else {
      html += `<span class="scope-pill">Global Frame: (no variables)</span>`;
    }

    destroyedGroups.forEach((desc) => {
      html += `<span class="scope-pill destroyed" title="Local variables destroyed after function finished">Destroyed local (${escapeHtml(desc)})</span>`;
    });

    html += `</div>`;
    container.innerHTML = html;
  }

  function setupLabs() {
    const labs = Array.from(document.querySelectorAll(".py-lab"));
    const labRegistry = [];

    labs.forEach((lab) => {
      const textarea = lab.querySelector(".py-textarea");
      const highlightCode = lab.querySelector(".py-highlight code");
      const gutter = lab.querySelector(".py-gutter");
      const runBtn = lab.querySelector(".lab-run-btn");
      const resetBtn = lab.querySelector(".lab-reset-btn");
      const copyBtn = lab.querySelector(".lab-copy-btn");
      const themeBtn = lab.querySelector(".lab-theme-btn");
      const outputEl = lab.querySelector(".py-output");
      const statusEl = lab.querySelector(".py-status");
      const inspectorEl = lab.querySelector(".py-scope-inspector");

      const initialCode = textarea.value;
      lab.setAttribute("data-lab-theme", document.body.getAttribute("data-code-theme") || "dark");

      function syncEditor() {
        const val = textarea.value;
        highlightCode.innerHTML = highlightPython(val);

        const lineCount = val.split("\n").length;
        let nums = "";
        for (let i = 1; i <= lineCount; i++) {
          nums += `<span>${i}</span>`;
        }
        gutter.innerHTML = nums;
      }

      function setLabTheme(theme) {
        lab.setAttribute("data-lab-theme", theme);
        if (themeBtn) {
          themeBtn.textContent = theme === "dark" ? "☀ Light" : "🌙 Dark";
        }
      }

      function executeLab() {
        const code = textarea.value;
        const result = window.PyScopeRunner.run(code);
        let text = result.output || "";

        if (result.error) {
          if (text && !text.endsWith("\n")) text += "\n";
          text += result.error.formatted;
          outputEl.classList.add("output-error");
          statusEl.textContent = `Error (${result.error.type} on line ${result.error.line})`;
        } else {
          outputEl.classList.remove("output-error");
          statusEl.textContent = text ? "Executed cleanly" : "Executed (no console output)";
        }

        outputEl.textContent = text || "(no output)";
        renderScopeInspector(inspectorEl, result);
        return result;
      }

      textarea.addEventListener("input", syncEditor);

      textarea.addEventListener("keydown", (e) => {
        if (e.key === "Tab") {
          e.preventDefault();
          const start = textarea.selectionStart;
          const end = textarea.selectionEnd;
          textarea.value =
            textarea.value.slice(0, start) + "    " + textarea.value.slice(end);
          textarea.selectionStart = textarea.selectionEnd = start + 4;
          syncEditor();
        } else if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
          e.preventDefault();
          executeLab();
        }
      });

      runBtn.addEventListener("click", executeLab);

      resetBtn.addEventListener("click", () => {
        textarea.value = initialCode;
        syncEditor();
        executeLab();
      });

      copyBtn.addEventListener("click", () => {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(textarea.value).then(() => {
            const prev = copyBtn.textContent;
            copyBtn.textContent = "Copied!";
            setTimeout(() => { copyBtn.textContent = prev; }, 1200);
          });
        }
      });

      themeBtn.addEventListener("click", () => {
        const cur = lab.getAttribute("data-lab-theme") === "light" ? "light" : "dark";
        setLabTheme(cur === "dark" ? "light" : "dark");
      });

      syncEditor();
      // Populate initial scope inspector cleanly without overwriting curated initial state
      const initialResult = window.PyScopeRunner.run(initialCode);
      renderScopeInspector(inspectorEl, initialResult);

      labRegistry.push({
        id: lab.getAttribute("data-lab-id"),
        lab,
        setLabTheme,
        executeLab,
        getCode: () => textarea.value,
      });
    });

    return labRegistry;
  }

  function setupToolbarControls(labRegistry) {
    const globalThemeBtn = document.getElementById("globalThemeBtn");
    const globalThemeLabel = document.getElementById("globalThemeLabel");
    const printPreviewBtn = document.getElementById("printPreviewBtn");
    const printPreviewLabel = document.getElementById("printPreviewLabel");
    const printBtn = document.getElementById("printBtn");

    let currentPageTheme = "light";
    let savedPageThemeBeforePreview = "light";
    let savedLabThemesBeforePreview = [];

    function applyGlobalPageTheme(theme) {
      currentPageTheme = theme;
      document.body.setAttribute("data-theme", theme);
      if (globalThemeLabel) {
        globalThemeLabel.textContent = theme === "dark" ? "Theme: Dark" : "Theme: Light";
      }
      if (globalThemeBtn) {
        const iconSpan = globalThemeBtn.querySelector(".icon");
        if (iconSpan) iconSpan.textContent = theme === "dark" ? "🌙" : "☀";
      }
    }

    if (globalThemeBtn) {
      globalThemeBtn.addEventListener("click", () => {
        applyGlobalPageTheme(currentPageTheme === "light" ? "dark" : "light");
      });
    }

    if (printPreviewBtn) {
      printPreviewBtn.addEventListener("click", () => {
        const isPreview = document.body.getAttribute("data-print-preview") === "true";
        if (!isPreview) {
          savedPageThemeBeforePreview = currentPageTheme;
          savedLabThemesBeforePreview = labRegistry.map((item) => ({
            item,
            theme: item.lab.getAttribute("data-lab-theme") === "light" ? "light" : "dark",
          }));
          document.body.setAttribute("data-print-preview", "true");
          printPreviewBtn.classList.add("active");
          printPreviewLabel.textContent = "Exit Print Preview";
          applyGlobalPageTheme("light");
          labRegistry.forEach((item) => item.setLabTheme("light"));
        } else {
          document.body.setAttribute("data-print-preview", "false");
          printPreviewBtn.classList.remove("active");
          printPreviewLabel.textContent = "Printer-Friendly View";
          applyGlobalPageTheme(savedPageThemeBeforePreview);
          savedLabThemesBeforePreview.forEach(({ item, theme }) => item.setLabTheme(theme));
        }
      });
    }

    if (printBtn) {
      printBtn.addEventListener("click", () => {
        window.print();
      });
    }
  }

  function setupTraceChecker() {
    const checkBtn = document.getElementById("checkTraceBtn");
    const showAnsBtn = document.getElementById("showTraceAnsBtn");
    const feedbackEl = document.getElementById("traceFeedback");
    const explanationEl = document.getElementById("traceExplanation");
    const inputs = Array.from(document.querySelectorAll(".trace-input"));

    if (checkBtn) {
      checkBtn.addEventListener("click", () => {
        let correctCount = 0;
        inputs.forEach((inp) => {
          const val = inp.value.trim();
          const ans = inp.getAttribute("data-answer");
          inp.classList.remove("correct", "wrong");
          if (val === ans) {
            inp.classList.add("correct");
            correctCount++;
          } else {
            inp.classList.add("wrong");
          }
        });

        if (correctCount === inputs.length) {
          feedbackEl.textContent = "3/3 correct! Great trace table analysis.";
          feedbackEl.className = "feedback-msg ok";
        } else {
          feedbackEl.textContent = `${correctCount}/${inputs.length} correct. Check the scope of each checkpoint!`;
          feedbackEl.className = "feedback-msg err";
        }
      });
    }

    if (showAnsBtn && explanationEl) {
      showAnsBtn.addEventListener("click", () => {
        const isHidden = explanationEl.classList.toggle("hidden");
        showAnsBtn.textContent = isHidden ? "Show Explanation" : "Hide Explanation";
      });
    }
  }

  function setupQuiz(labRegistry) {
    const explanations = {
      0: {
        ok: "Correct! Without 'global', temp = 22 creates an independent local variable that shadows global temp inside indoor_mode(). Global temp stays 28.",
        wrong: "Not quite — assigning temp = 22 inside indoor_mode() creates a local variable in a separate memory location, leaving global temp as 28.",
      },
      1: {
        ok: "Correct! tax_rate is a local variable inside calc_bill(), so it is destroyed once the sub-program finishes execution, causing a NameError.",
        wrong: "Careful! Local variables only exist during function execution and are destroyed afterward, so accessing tax_rate outside causes a NameError.",
      },
      2: {
        ok: "Correct! Python scans the function body first: seeing 'ticket_count =' marks it as local everywhere in the function, causing UnboundLocalError when reading it before assignment.",
        wrong: "Try again! Because ticket_count is assigned inside the function without 'global', Python treats it as a local variable and fails when reading it on the right-hand side.",
      },
    };

    const items = Array.from(document.querySelectorAll(".quiz-item"));
    items.forEach((item, idx) => {
      const correctOpt = item.getAttribute("data-correct");
      const options = Array.from(item.querySelectorAll(".quiz-opt"));
      const fb = item.querySelector(".quiz-feedback");

      options.forEach((btn) => {
        btn.addEventListener("click", () => {
          const chosen = btn.getAttribute("data-opt");
          options.forEach((o) => o.classList.remove("is-correct", "is-wrong"));

          if (chosen === correctOpt) {
            btn.classList.add("is-correct");
            fb.textContent = explanations[idx].ok;
            fb.style.color = "var(--success)";
          } else {
            btn.classList.add("is-wrong");
            fb.textContent = explanations[idx].wrong;
            fb.style.color = "var(--error)";
          }
        });
      });
    });

    const verifyBtn = document.getElementById("verifyChallengeBtn");
    const challengeFb = document.getElementById("challengeFeedback");
    const quizLab = labRegistry.find((l) => l.id === "lab-quiz");

    if (verifyBtn && quizLab) {
      verifyBtn.addEventListener("click", () => {
        const res = quizLab.executeLab();
        const code = quizLab.getCode();
        const printed145 = (res.output || "").trim() === "145";
        const stock145 = res.globals && res.globals.warehouse_stock === "145";
        const usedGlobal = /\bglobal\s+warehouse_stock\b/.test(code);

        if (res.ok && printed145 && stock145 && usedGlobal) {
          challengeFb.textContent = "Awesome! Global warehouse_stock is properly updated to 145 using 'global'.";
          challengeFb.className = "feedback-msg ok";
        } else if (res.ok && printed145 && stock145) {
          challengeFb.textContent = "Output is 145! Make sure you updated warehouse_stock inside restock_warehouse() using 'global warehouse_stock'.";
          challengeFb.className = "feedback-msg ok";
        } else {
          challengeFb.textContent = "Not quite yet — add 'global warehouse_stock' and 'warehouse_stock = warehouse_stock + crate_qty' inside restock_warehouse().";
          challengeFb.className = "feedback-msg err";
        }
      });
    }
  }

  function setupSidebarScrollSpy() {
    const links = Array.from(document.querySelectorAll(".sidebar .nav-link"));
    const sections = links
      .map((l) => document.querySelector(l.getAttribute("href")))
      .filter(Boolean);

    if (!("IntersectionObserver" in window) || sections.length === 0) return;

    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            const id = entry.target.getAttribute("id");
            links.forEach((l) => {
              l.classList.toggle("active", l.getAttribute("href") === `#${id}`);
            });
          }
        });
      },
      { rootMargin: "-20% 0px -65% 0px" }
    );

    sections.forEach((sec) => observer.observe(sec));
  }

  document.addEventListener("DOMContentLoaded", () => {
    const labRegistry = setupLabs();
    setupToolbarControls(labRegistry);
    setupTraceChecker();
    setupQuiz(labRegistry);
    setupSidebarScrollSpy();
  });
})();
