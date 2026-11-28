const chatLog = document.getElementById('chatLog');
const textInput = document.getElementById('textInput');
const sendBtn = document.getElementById('sendBtn');
const micBtn = document.getElementById('micBtn');
const coreTrigger = document.getElementById('coreTrigger');
const statusText = document.getElementById('statusText');
const newSessionBtn = document.getElementById('newSessionBtn');

const CURRENT_SESSION_KEY = 'jarvis_current_session_v1';
const ARCHIVE_MEMORY_KEY = 'jarvis_past_archives_v1';

let currentHistory = JSON.parse(localStorage.getItem(CURRENT_SESSION_KEY)) || [];
let pastArchives = JSON.parse(localStorage.getItem(ARCHIVE_MEMORY_KEY)) || [];
let isListening = false;

function setSystemState(state, label) {
  document.body.className = state ? `state-${state}` : '';
  statusText.textContent = label;
  micBtn.classList.toggle('active', state === 'listening');
}

function appendMessage(role, text, timestamp = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })) {
  const div = document.createElement('div');
  div.className = `msg ${role === 'user' ? 'user' : 'jarvis'}`;
  div.innerHTML = `
    <div class="msg-meta">${role === 'user' ? 'YOU' : 'J.A.R.V.I.S.'} • ${timestamp}</div>
    <div>${escapeHtml(text)}</div>
  `;
  chatLog.appendChild(div);
  chatLog.scrollTop = chatLog.scrollHeight;
}

function escapeHtml(str) {
  return str.replace(/[&<>"']/g, (m) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[m]));
}

function initMemory() {
  if (currentHistory.length === 0) {
    const greeting = pastArchives.length > 0
      ? 'Welcome back, Sir. Previous session logs are loaded. How may I assist?'
      : 'JARVIS online. All systems nominal. How may I assist you today?';
    appendMessage('jarvis', greeting);
  } else {
    currentHistory.forEach((item) => appendMessage(item.role, item.text, item.time));
  }
}

function getPastArchiveContext() {
  if (pastArchives.length === 0) return '';
  return pastArchives
    .slice(-15)
    .map((entry) => `[${entry.date}] ${entry.role === 'user' ? 'User' : 'JARVIS'}: ${entry.text}`)
    .join('\n');
}

function archiveCurrentSession() {
  if (currentHistory.length === 0) return;
  const dateStamp = new Date().toLocaleDateString();
  const stampedEntries = currentHistory.map((m) => ({
    date: `${dateStamp} ${m.time || ''}`.trim(),
    role: m.role,
    text: m.text
  }));
  pastArchives = [...pastArchives, ...stampedEntries].slice(-60);
  localStorage.setItem(ARCHIVE_MEMORY_KEY, JSON.stringify(pastArchives));
  currentHistory = [];
  localStorage.removeItem(CURRENT_SESSION_KEY);
  chatLog.innerHTML = '';
  appendMessage('jarvis', 'Session archived to long-term memory. Starting fresh session, Sir.');
}

newSessionBtn.addEventListener('click', archiveCurrentSession);

function speakResponse(text) {
  if (!('speechSynthesis' in window)) return;
  window.speechSynthesis.cancel();

  const utterance = new SpeechSynthesisUtterance(text);
  const voices = window.speechSynthesis.getVoices();
  const britishVoice = voices.find((v) => v.lang.includes('en-GB') && v.name.includes('Daniel'))
    || voices.find((v) => v.lang.includes('en-GB'))
    || voices[0];

  if (britishVoice) utterance.voice = britishVoice;
  utterance.rate = 1.03;
  utterance.pitch = 0.95;

  utterance.onstart = () => setSystemState('speaking', 'VOCALIZING');
  utterance.onend = () => setSystemState('', 'SYSTEM ONLINE');
  utterance.onerror = () => setSystemState('', 'SYSTEM ONLINE');

  window.speechSynthesis.speak(utterance);
}

async function sendCommand(text) {
  const cleanText = text.trim();
  if (!cleanText) return;

  window.speechSynthesis.cancel();
  const timeNow = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  appendMessage('user', cleanText, timeNow);
  textInput.value = '';
  setSystemState('thinking', 'PROCESSING...');

  try {
    const response = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: cleanText,
        history: currentHistory.slice(-12),
        pastArchiveSummary: getPastArchiveContext()
      })
    });

    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Server error');

    const replyTime = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    appendMessage('jarvis', data.reply, replyTime);

    currentHistory.push({ role: 'user', text: cleanText, time: timeNow });
    currentHistory.push({ role: 'model', text: data.reply, time: replyTime });
    localStorage.setItem(CURRENT_SESSION_KEY, JSON.stringify(currentHistory));

    const dateStamp = new Date().toLocaleDateString();
    pastArchives.push(
      { date: `${dateStamp} ${timeNow}`, role: 'user', text: cleanText },
      { date: `${dateStamp} ${replyTime}`, role: 'model', text: data.reply }
    );
    pastArchives = pastArchives.slice(-60);
    localStorage.setItem(ARCHIVE_MEMORY_KEY, JSON.stringify(pastArchives));

    speakResponse(data.reply);
  } catch (err) {
    setSystemState('', 'SYSTEM ERROR');
    appendMessage('jarvis', `Warning: ${err.message}`);
  }
}

const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
let recognition = null;

if (SpeechRecognition) {
  recognition = new SpeechRecognition();
  recognition.lang = 'en-US';
  recognition.interimResults = false;
  recognition.maxAlternatives = 1;

  recognition.onstart = () => {
    isListening = true;
    setSystemState('listening', 'LISTENING...');
  };

  recognition.onresult = (event) => {
    const transcript = event.results[0][0].transcript;
    isListening = false;
    sendCommand(transcript);
  };

  recognition.onerror = (event) => {
    isListening = false;
    setSystemState('', 'MIC STANDBY');
    if (event.error === 'not-allowed') {
      appendMessage('jarvis', 'Microphone permission denied. Please enable microphone access in iOS Safari settings.');
    }
  };

  recognition.onend = () => {
    if (isListening) {
      isListening = false;
      setSystemState('', 'SYSTEM ONLINE');
    }
  };
}

function toggleListening() {
  if (!recognition) {
    appendMessage('jarvis', 'Speech recognition is not supported in this browser. Please use Safari on iOS.');
    return;
  }
  window.speechSynthesis.cancel();
  if (isListening) {
    recognition.stop();
    isListening = false;
    setSystemState('', 'SYSTEM ONLINE');
  } else {
    try {
      recognition.start();
    } catch (e) {
      console.warn(e);
    }
  }
}

micBtn.addEventListener('click', toggleListening);
coreTrigger.addEventListener('click', toggleListening);
sendBtn.addEventListener('click', () => sendCommand(textInput.value));
textInput.addEventListener('keypress', (e) => {
  if (e.key === 'Enter') sendCommand(textInput.value);
});

if ('speechSynthesis' in window) {
  window.speechSynthesis.onvoiceschanged = () => window.speechSynthesis.getVoices();
}

initMemory();

if (window.location.search.includes('listen=1')) {
  setTimeout(() => toggleListening(), 600);
}
