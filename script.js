const WEB_APP_URL =
  "https://script.google.com/macros/s/AKfycbz8yT7NyQxUaugNQ-xfVqUv9RavvFe1aM4zj0obNoixwHBjDalnBIe6x7WWK7B_kPtdwg/exec";

const SHOW_RATIONALE = false;
const MAX_SUGGESTIONS = 5;
const MAX_CATEGORY_QUESTIONS = 6;
const MIN_DIRECT_MATCH_SCORE = 8;

// Automatic FAQ refresh every 30 seconds
const FAQ_REFRESH_INTERVAL_MS = 30000;
const FAQ_REQUEST_TIMEOUT_MS = 15000;

const CATEGORY_ICONS = {
  assessment: "📘",
  ict: "💻",
  cockpit: "🧭",
  parents: "👨‍👩‍👧",
  parent: "👨‍👩‍👧",
  staff: "👩‍🏫",
  safety: "🦺",
  finance: "💰",
  admin: "📋",
  student: "🎓",
  students: "🎓",
  attendance: "🗓️",
  school: "🏫",
  others: "📌",
  other: "📌"
};

const STOP_WORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "can", "could",
  "did", "do", "does", "for", "from", "had", "has", "have",
  "how", "i", "in", "is", "it", "may", "me", "my", "of",
  "on", "or", "our", "please", "should", "the", "their",
  "this", "to", "we", "what", "when", "where", "which",
  "who", "why", "will", "with", "would", "you", "your"
]);

let faqData = [];
let categoryData = [];
let chatClosed = false;
let faqLoaded = false;
let refreshPromise = null;
let requestNumber = 0;
let actionInProgress = false;
let chatVersion = 0;
let lastChecked = null;

const chatForm = document.getElementById("chatForm");
const questionInput = document.getElementById("questionInput");
const sendButton = document.getElementById("sendButton");
const chatMessages = document.getElementById("chatMessages");
const resetButton = document.getElementById("resetButton");
const statusBar = document.getElementById("statusBar");

const starterButtonsContainer =
  document.querySelector(".starter-buttons");


/* =====================================================
   INITIALISE CHATBOT AND AUTOMATIC REFRESH
===================================================== */

document.addEventListener("DOMContentLoaded", () => {
  setInputEnabled(false);

  loadFaqData();

  // Automatically retrieve latest FAQs every 30 seconds
  window.setInterval(() => {
    if (!document.hidden) {
      loadFaqData();
    }
  }, FAQ_REFRESH_INTERVAL_MS);

  // Refresh when staff return to the chatbot tab
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      loadFaqData();
    }
  });

  // Refresh when internet connection is restored
  window.addEventListener("online", () => {
    loadFaqData();
  });
});

chatForm.addEventListener("submit", (event) => {
  event.preventDefault();
  submitQuestion(questionInput.value);
});

resetButton.addEventListener("click", startNewChat);


/* =====================================================
   LOAD AND AUTOMATICALLY REFRESH GOOGLE SHEET DATA
===================================================== */

function loadFaqData() {

  // Prevent simultaneous duplicate requests
  if (refreshPromise) {
    return refreshPromise;
  }

  refreshPromise = new Promise((resolve) => {

    const callbackName =
      `receiveHelpBotData_${Date.now()}_${++requestNumber}`;

    const scriptTag = document.createElement("script");

    let finished = false;

    const timeoutId = window.setTimeout(() => {
      fail("The FAQ connection timed out.");
    }, FAQ_REQUEST_TIMEOUT_MS);


    function cleanup() {

      window.clearTimeout(timeoutId);

      scriptTag.remove();

      // Ignore delayed responses
      window[callbackName] = () => {};

      window.setTimeout(() => {
        delete window[callbackName];
      }, 60000);
    }


    function fail(message) {

      if (finished) return;

      finished = true;

      cleanup();

      // Keep previously loaded FAQs if connection fails
      setStatus(
        faqLoaded
          ? `Unable to refresh FAQs. Using last loaded information (checked ${formatLastUpdatedDate(lastChecked)}).`
          : `${message} Retrying automatically…`,
        "error"
      );

      syncInputState();

      resolve(false);
    }


    window[callbackName] = (payload) => {

      if (finished) return;

      if (
        !payload ||
        payload.ok !== true ||
        !Array.isArray(payload.items)
      ) {

        fail(
          payload?.error ||
          "The FAQ information could not be loaded."
        );

        return;
      }

      try {

        const nextFaqData = payload.items

          .filter((item) =>
            item && item.question && item.response
          )

          .map((item) => ({
            id: String(item.id ?? "").trim(),
            question: String(item.question || "").trim(),
            category: String(item.category || "").trim(),
            keywords: String(item.keywords || "").trim(),
            response: String(item.response || "").trim(),
            rationale: String(item.rationale || "").trim(),
            kp: String(item.kp || "").trim()
          }))

          .filter((item) =>
            item.question && item.response
          );

        const oldCategories =
          JSON.stringify(categoryData);

        const firstLoad = !faqLoaded;

        // Replace existing FAQs completely.
        // Newly added, edited and deleted rows are reflected.
        faqData = nextFaqData;

        categoryData = buildCategoriesFromFaq();

        faqLoaded = true;

        lastChecked = new Date();

        // Update category buttons only when needed
        if (
          firstLoad ||
          oldCategories !== JSON.stringify(categoryData)
        ) {
          renderCategoryButtons(categoryData);
        }

        setStatus(
          `FAQs synced · Last checked ${formatLastUpdatedDate(lastChecked)}`,
          "ready"
        );

        finished = true;

        cleanup();

        syncInputState();

        if (
          firstLoad &&
          !chatClosed &&
          !actionInProgress
        ) {
          questionInput.focus();
        }

        resolve(true);

      } catch (error) {

        fail(
          "The FAQ information could not be processed."
        );
      }
    };


    scriptTag.onerror = () => {

      fail(
        "The FAQ information could not be reached."
      );
    };


    // Unique URL prevents reuse of cached browser responses
    const separator =
      WEB_APP_URL.includes("?") ? "&" : "?";

    scriptTag.src =
      `${WEB_APP_URL}${separator}` +
      `callback=${encodeURIComponent(callbackName)}` +
      `&v=${Date.now()}_${requestNumber}`;

    document.body.appendChild(scriptTag);

  }).finally(() => {

    refreshPromise = null;

  });

  return refreshPromise;
}


/* =====================================================
   RETRIEVE LATEST FAQ BEFORE ANSWERING
===================================================== */

async function withFreshFaq(action) {

  if (chatClosed || actionInProgress) {
    return;
  }

  const version = chatVersion;

  actionInProgress = true;

  syncInputState();

  try {

    await loadFaqData();

    if (
      version !== chatVersion ||
      chatClosed
    ) {
      return;
    }

    if (!faqLoaded) {

      appendBotMessage(
        "I could not connect to the FAQ sheet. Please try again shortly."
      );

      return;
    }

    action();

  } finally {

    if (version === chatVersion) {

      actionInProgress = false;

      syncInputState();
    }
  }
}


function syncInputState() {

  setInputEnabled(
    faqLoaded &&
    !chatClosed &&
    !actionInProgress
  );
}


// Retrieve the latest version of a previously displayed FAQ
function findCurrentFaq(item) {

  if (item.id) {

    const matches = faqData.filter(
      (entry) => entry.id === item.id
    );

    if (matches.length === 1) {
      return matches[0];
    }
  }

  const matches = faqData.filter(
    (entry) =>
      normalize(entry.question) === normalize(item.question) &&
      normalize(entry.category) === normalize(item.category)
  );

  return matches.length === 1
    ? matches[0]
    : null;
}


/* =====================================================
   DYNAMIC CATEGORY BUTTONS
===================================================== */

function buildCategoriesFromFaq() {

  return [
    ...new Set(
      faqData
        .map((item) => item.category)
        .filter(Boolean)
    )
  ].sort((a, b) => a.localeCompare(b));
}


function renderCategoryButtons(categories) {

  if (!starterButtonsContainer) {
    return;
  }

  starterButtonsContainer.innerHTML = "";

  if (!categories.length) {

    const button = createStarterButton(
      "View common questions",
      "common"
    );

    starterButtonsContainer.appendChild(button);

    return;
  }

  categories.forEach((category) => {

    const icon = getCategoryIcon(category);

    const button = createStarterButton(
      `${icon} ${category}`,
      category
    );

    starterButtonsContainer.appendChild(button);
  });
}


function createStarterButton(label, category) {

  const button = document.createElement("button");

  button.type = "button";

  button.className = "starter-button";

  button.textContent = label;

  button.addEventListener("click", () => {
    showCategoryQuestions(category);
  });

  return button;
}


function getCategoryIcon(category) {

  const normalCategory = normalize(category);

  for (const [key, icon] of Object.entries(CATEGORY_ICONS)) {

    if (normalCategory.includes(key)) {
      return icon;
    }
  }

  return "📌";
}


function showCategoryQuestions(category) {

  return withFreshFaq(() => {
    showFreshCategoryQuestions(category);
  });
}


function showFreshCategoryQuestions(category) {

  removePendingFeedback();

  const displayCategory =
    category === "common"
      ? "Common questions"
      : category;

  appendUserMessage(displayCategory);

  let items;

  if (category === "common") {

    items = faqData.slice(
      0,
      MAX_CATEGORY_QUESTIONS
    );

  } else {

    items = faqData

      .filter(
        (item) =>
          normalize(item.category) ===
          normalize(category)
      )

      .slice(0, MAX_CATEGORY_QUESTIONS);
  }

  if (!items.length) {

    appendBotMessage(
      "There are currently no questions listed under this category."
    );

    return;
  }

  appendQuestionChoices(
    items,
    `Here are some ${displayCategory} questions:`
  );
}


/* =====================================================
   QUESTION HANDLING
===================================================== */

function submitQuestion(rawQuestion) {

  const question =
    String(rawQuestion || "").trim();

  if (
    !question ||
    chatClosed ||
    actionInProgress
  ) {
    return;
  }

  // Retrieve the latest FAQ information before answering
  return withFreshFaq(() => {
    answerFreshQuestion(question);
  });
}


function answerFreshQuestion(question) {

  removePendingFeedback();

  appendUserMessage(question);

  questionInput.value = "";

  const matches = rankFaqItems(question);

  if (
    matches.length === 0 ||
    matches[0].score <= 0
  ) {

    appendNoMatchMessage();

    return;
  }

  const best = matches[0];

  const second = matches[1];

  const isClearWinner =

    best.score >= MIN_DIRECT_MATCH_SCORE &&

    (
      !second ||
      best.score >= second.score * 1.35
    );

  if (isClearWinner) {

    appendAnswer(best.item);

    return;
  }

  const suggestions = matches

    .filter((match) => match.score > 0)

    .slice(0, MAX_SUGGESTIONS)

    .map((match) => match.item);

  if (suggestions.length === 1) {

    appendAnswer(suggestions[0]);

  } else {

    appendQuestionChoices(
      suggestions,
      "I found a few related questions. Please select the closest one:"
    );
  }
}


/* =====================================================
   SEARCH AND MATCHING
===================================================== */

function rankFaqItems(question) {

  const normalQuestion = normalize(question);

  const questionTokens = tokenize(question);

  if (!normalQuestion) {
    return [];
  }

  return faqData

    .map((item) => ({

      item,

      score: calculateScore(
        item,
        normalQuestion,
        questionTokens
      )

    }))

    .sort((a, b) => b.score - a.score);
}


function calculateScore(
  item,
  normalQuestion,
  questionTokens
) {

  const itemQuestion = normalize(item.question);

  const category = normalize(item.category);

  const keywordPhrases = splitKeywords(item.keywords);

  const searchableText = normalize(
    `${item.question} ${item.category} ${item.keywords}`
  );

  let score = 0;

  if (
    itemQuestion &&
    normalQuestion === itemQuestion
  ) {

    score += 100;

  } else if (

    itemQuestion &&

    (
      itemQuestion.includes(normalQuestion) ||
      normalQuestion.includes(itemQuestion)
    )

  ) {

    score += 28;
  }


  if (
    category &&
    normalQuestion === category
  ) {

    score += 25;

  } else if (
    category &&
    normalQuestion.includes(category)
  ) {

    score += 14;
  }


  keywordPhrases.forEach((phrase) => {

    const normalPhrase = normalize(phrase);

    if (!normalPhrase) {
      return;
    }

    if (normalQuestion === normalPhrase) {

      score += 35;

    } else if (
      normalQuestion.includes(normalPhrase)
    ) {

      score += 18;

    } else {

      const phraseTokens = tokenize(normalPhrase);

      const matchedTokens = phraseTokens.filter(
        (token) => questionTokens.includes(token)
      );

      score += matchedTokens.length * 4;
    }
  });


  questionTokens.forEach((token) => {

    if (searchableText.includes(token)) {

      score += token.length >= 7 ? 5 : 3;
    }
  });

  return score;
}


function normalize(value) {

  return String(value || "")

    .toLowerCase()

    .normalize("NFKD")

    .replace(/[’']/g, "")

    .replace(/[^a-z0-9\s-]/g, " ")

    .replace(/\s+/g, " ")

    .trim();
}


function tokenize(value) {

  return normalize(value)

    .split(" ")

    .filter(
      (word) =>
        word.length > 1 &&
        !STOP_WORDS.has(word)
    );
}


function splitKeywords(value) {

  return String(value || "")

    .split(/[,;\n|]+/)

    .map((keyword) => keyword.trim())

    .filter(Boolean);
}


/* =====================================================
   CHAT MESSAGES
===================================================== */

function appendUserMessage(text) {

  const row = document.createElement("div");

  row.className = "message-row user-row";

  const bubble = document.createElement("div");

  bubble.className = "message user-message";

  bubble.textContent = text;

  row.appendChild(bubble);

  chatMessages.appendChild(row);

  scrollToLatest();
}


function appendBotMessage(text) {

  const row = createBotRow();

  const bubble = row.querySelector(".message");

  bubble.textContent = text;

  chatMessages.appendChild(row);

  scrollToLatest();

  return row;
}


function appendAnswer(item) {

  const row = createBotRow();

  const bubble = row.querySelector(".message");

  if (item.category) {

    const category = document.createElement("div");

    category.className = "answer-category";

    category.textContent =
      `${getCategoryIcon(item.category)} ${item.category}`;

    bubble.appendChild(category);
  }


  const answer = document.createElement("div");

  answer.className = "answer-text";

  answer.textContent = item.response;

  bubble.appendChild(answer);


  if (
    SHOW_RATIONALE &&
    item.rationale
  ) {

    const rationale = document.createElement("div");

    rationale.className = "answer-rationale";

    rationale.textContent =
      `Rationale: ${item.rationale}`;

    bubble.appendChild(rationale);
  }

  chatMessages.appendChild(row);

  appendFeedbackPrompt(item);

  scrollToLatest();
}


function appendQuestionChoices(
  items,
  introductionText
) {

  const row = createBotRow();

  const bubble = row.querySelector(".message");

  const introduction = document.createElement("p");

  introduction.textContent = introductionText;

  bubble.appendChild(introduction);

  const list = document.createElement("div");

  list.className = "suggestion-list";


  items.forEach((item) => {

    const button = document.createElement("button");

    button.type = "button";

    button.className = "suggestion-button";

    button.textContent = item.question;

    button.addEventListener("click", () => {

      // Refresh even when staff select a suggested question
      withFreshFaq(() => {

        if (!row.isConnected) {
          return;
        }

        const currentItem = findCurrentFaq(item);

        row.remove();

        removePendingFeedback();

        appendUserMessage(
          currentItem?.question || item.question
        );

        if (currentItem) {

          appendAnswer(currentItem);

        } else {

          appendBotMessage(
            "This FAQ has been changed or removed. Please search again using the latest information."
          );
        }
      });
    });

    list.appendChild(button);
  });


  bubble.appendChild(list);

  chatMessages.appendChild(row);

  scrollToLatest();
}


function appendNoMatchMessage() {

  const row = createBotRow();

  const bubble = row.querySelector(".message");

  const message = document.createElement("p");

  message.textContent =

    "I’m sorry, I could not find a matching answer. " +

    "Please try using a shorter phrase, another keyword or one of the categories above.";

  bubble.appendChild(message);


  const help = document.createElement("p");

  help.style.marginTop = "12px";

  help.textContent =

    "You may also approach the relevant department or Key Personnel for clarification.";

  bubble.appendChild(help);

  chatMessages.appendChild(row);

  scrollToLatest();
}


/* =====================================================
   FEEDBACK
===================================================== */

function appendFeedbackPrompt(item) {

  const row = createBotRow();

  row.classList.add("feedback-row");

  const bubble = row.querySelector(".message");

  const question = document.createElement("p");

  question.innerHTML =

    "<strong>Did I answer your enquiry?</strong><br>" +

    "Please select an option below.";

  bubble.appendChild(question);


  const panel = document.createElement("div");

  panel.className = "feedback-panel";


  const yesButton = document.createElement("button");

  yesButton.type = "button";

  yesButton.className = "feedback-button yes";

  yesButton.textContent =
    "✓ Yes, that answers my enquiry";

  yesButton.addEventListener("click", () => {

    handleYes(row);
  });


  const noButton = document.createElement("button");

  noButton.type = "button";

  noButton.className = "feedback-button no";

  noButton.textContent =
    "✕ No, I need more help";

  noButton.addEventListener("click", () => {

    handleNo(row, item);
  });


  panel.append(yesButton, noButton);

  bubble.appendChild(panel);

  chatMessages.appendChild(row);

  scrollToLatest();
}


function handleYes(feedbackRow) {

  if (actionInProgress || chatClosed) {
    return;
  }

  feedbackRow.remove();

  appendUserMessage(
    "Yes, that answers my enquiry."
  );

  chatClosed = true;

  setInputEnabled(false);


  const row = createBotRow();

  const bubble = row.querySelector(".message");

  bubble.classList.add("closed-message");


  const message = document.createElement("p");

  message.innerHTML =

    "<strong>Thank you.</strong><br>" +

    "I’m glad I could help. This chat is now closed.";

  bubble.appendChild(message);


  const restartButton = document.createElement("button");

  restartButton.type = "button";

  restartButton.className = "restart-button";

  restartButton.textContent =
    "Start a new enquiry";

  restartButton.addEventListener(
    "click",
    startNewChat
  );

  bubble.appendChild(restartButton);

  chatMessages.appendChild(row);

  scrollToLatest();
}


function handleNo(feedbackRow, item) {

  if (actionInProgress || chatClosed) {
    return;
  }

  feedbackRow.remove();

  appendUserMessage(
    "No, I need more help."
  );


  const row = createBotRow();

  const bubble = row.querySelector(".message");

  const introduction = document.createElement("p");

  introduction.innerHTML =

    "<strong>No problem.</strong><br>" +

    "You may ask another question below or approach the relevant Key Personnel for clarification.";

  bubble.appendChild(introduction);


  const kpCard = document.createElement("div");

  kpCard.className = "kp-card";


  const kpTitle = document.createElement("strong");

  kpTitle.textContent = "Key Personnel:";


  const kpName = document.createElement("div");

  kpName.textContent =

    item.kp ||

    "Please approach the relevant department or Key Personnel.";


  kpCard.append(
    kpTitle,
    document.createElement("br"),
    kpName
  );

  bubble.appendChild(kpCard);


  const followUp = document.createElement("p");

  followUp.style.marginTop = "12px";

  followUp.textContent = "How else can I help you?";

  bubble.appendChild(followUp);

  chatMessages.appendChild(row);

  syncInputState();

  questionInput.focus();

  scrollToLatest();
}


/* =====================================================
   RESET AND HELPERS
===================================================== */

function removePendingFeedback() {

  chatMessages

    .querySelectorAll(".feedback-row")

    .forEach((row) => row.remove());
}


function createBotRow() {

  const row = document.createElement("div");

  row.className = "message-row bot-row";


  const avatar = document.createElement("div");

  avatar.className = "message-avatar";

  avatar.setAttribute("aria-hidden", "true");

  avatar.textContent = "🤖";


  const bubble = document.createElement("div");

  bubble.className = "message bot-message";


  row.append(avatar, bubble);

  return row;
}


function startNewChat() {

  chatVersion++;

  actionInProgress = false;

  chatClosed = false;


  const rows = [
    ...chatMessages.querySelectorAll(".message-row")
  ];

  rows

    .filter(
      (row) =>
        !row.classList.contains("welcome-row")
    )

    .forEach((row) => row.remove());


  questionInput.value = "";

  syncInputState();

  questionInput.focus();

  scrollToLatest();

  // Retrieve latest FAQ data whenever a new chat starts
  loadFaqData();
}


function setStatus(message, type = "") {

  statusBar.textContent = message;

  statusBar.className =
    `status-bar ${type}`.trim();
}


function setInputEnabled(enabled) {

  questionInput.disabled = !enabled;

  sendButton.disabled = !enabled;
}


function formatLastUpdatedDate(dateValue) {

  if (!dateValue) {
    return "recently";
  }

  const date = new Date(dateValue);

  if (Number.isNaN(date.getTime())) {
    return "recently";
  }


  return new Intl.DateTimeFormat(

    "en-SG",

    {
      day: "numeric",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
      timeZone: "Asia/Singapore"
    }

  ).format(date);
}


function scrollToLatest() {

  requestAnimationFrame(() => {

    chatMessages.scrollTop =
      chatMessages.scrollHeight;
  });
}
