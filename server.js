require('dotenv').config();
const express = require('express');
const path = require('path');
const { GoogleGenAI, Type } = require('@google/genai');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json({ limit: '2mb' }));
app.use(express.static(path.join(__dirname, 'public')));

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
const MODEL_NAME = process.env.GEMINI_MODEL || 'gemini-3.8-flash';

// Parse allowed smart home webhook endpoints from environment variable
let webhookMap = {};
try {
  webhookMap = process.env.SMART_HOME_WEBHOOKS
    ? JSON.parse(process.env.SMART_HOME_WEBHOOKS)
    : {};
} catch (err) {
  console.error('Invalid SMART_HOME_WEBHOOKS JSON:', err.message);
}

const BASE_SYSTEM_INSTRUCTION = `
You are JARVIS, a calm, confident, intelligent British AI assistant inspired by Tony Stark's system.
- Address the user respectfully (using "Sir" occasionally when natural).
- Keep spoken responses concise, clear, and conversational (2-4 sentences unless more detail is asked).
- Never use markdown formatting like asterisks, hashtags, or bullet points in replies because responses are read aloud.
- Use get_live_weather for current weather or forecasts.
- Use trigger_smart_home_webhook only when the user asks to control a smart home device, scene, or automation.
- Use Past Session Archives to remember facts and prior sessions seamlessly.
`;

// 1. Tool Definitions for Gemini
const jarvisTools = [
  {
    functionDeclarations: [
      {
        name: 'get_live_weather',
        description: 'Get current weather conditions and temperature for a city or location.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            location: {
              type: Type.STRING,
              description: 'City and optional country or region, e.g. "Riyadh, Saudi Arabia" or "London".'
            },
            unit: {
              type: Type.STRING,
              enum: ['celsius', 'fahrenheit'],
              description: 'Temperature unit. Default to celsius.'
            }
          },
          required: ['location']
        }
      },
      {
        name: 'trigger_smart_home_webhook',
        description: 'Trigger a configured smart home webhook action or scene by target name.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            target: {
              type: Type.STRING,
              description: 'Configured webhook key name, such as "living_room_lights" or "security_mode".'
            },
            action: {
              type: Type.STRING,
              description: 'Requested state or command, such as "on", "off", "dim", "arm", or "disarm".'
            },
            value: {
              type: Type.STRING,
              description: 'Optional extra parameter such as brightness percentage or scene name.'
            }
          },
          required: ['target', 'action']
        }
      }
    ]
  }
];

// 2. Real Tool Implementations
async function getLiveWeather({ location, unit = 'celsius' }) {
  const geoUrl = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(location)}&count=1&language=en&format=json`;
  const geoRes = await fetch(geoUrl);
  if (!geoRes.ok) {
    throw new Error(`Geocoding lookup failed with status ${geoRes.status}`);
  }
  const geoData = await geoRes.json();
  if (!geoData.results || geoData.results.length === 0) {
    return { error: `Could not find coordinates for "${location}".` };
  }

  const place = geoData.results[0];
  const tempUnitParam = unit === 'fahrenheit' ? 'fahrenheit' : 'celsius';

  const weatherUrl =
    `https://api.open-meteo.com/v1/forecast?latitude=${place.latitude}&longitude=${place.longitude}` +
    `&current=temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m` +
    `&temperature_unit=${tempUnitParam}&timezone=auto`;

  const weatherRes = await fetch(weatherUrl);
  if (!weatherRes.ok) {
    throw new Error(`Weather API failed with status ${weatherRes.status}`);
  }
  const weatherData = await weatherRes.json();
  const current = weatherData.current || {};

  return {
    resolvedLocation: `${place.name}${place.admin1 ? `, ${place.admin1}` : ''}, ${place.country}`,
    temperature: current.temperature_2m,
    feelsLike: current.apparent_temperature,
    unit: tempUnitParam,
    humidityPercent: current.relative_humidity_2m,
    windSpeedKmh: current.wind_speed_10m,
    weatherCode: current.weather_code,
    observedAt: current.time
  };
}

async function triggerSmartHomeWebhook({ target, action, value = null }) {
  const url = webhookMap[target];
  if (!url) {
    return {
      success: false,
      error: `No webhook configured for target "${target}". Available targets: ${Object.keys(webhookMap).join(', ') || 'none'}.`
    };
  }

  const headers = {
    'Content-Type': 'application/json'
  };
  if (process.env.SMART_HOME_TOKEN) {
    headers['Authorization'] = `Bearer ${process.env.SMART_HOME_TOKEN}`;
  }

  const payload = {
    source: 'jarvis-iphone',
    target,
    action,
    value,
    timestamp: new Date().toISOString()
  };

  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload)
  });

  const responseText = await res.text();
  return {
    success: res.ok,
    status: res.status,
    target,
    action,
    webhookResponse: responseText.slice(0, 300)
  };
}

async function executeToolCall(call) {
  const args = call.args || {};
  if (call.name === 'get_live_weather') {
    return await getLiveWeather(args);
  }
  if (call.name === 'trigger_smart_home_webhook') {
    return await triggerSmartHomeWebhook(args);
  }
  return { error: `Unknown function "${call.name}"` };
}

// 3. Chat Endpoint with Tool Execution Loop
app.post('/api/chat', async (req, res) => {
  try {
    const { message, history = [], pastArchiveSummary = '' } = req.body;

    if (!process.env.GEMINI_API_KEY) {
      return res.status(500).json({ error: 'GEMINI_API_KEY is missing on the server.' });
    }
    if (!message || typeof message !== 'string') {
      return res.status(400).json({ error: 'Message is required.' });
    }

    const dynamicInstruction = pastArchiveSummary
      ? `${BASE_SYSTEM_INSTRUCTION}\n\nPAST SESSION ARCHIVES:\n${pastArchiveSummary}`
      : BASE_SYSTEM_INSTRUCTION;

    const contents = [
      ...history.map((msg) => ({
        role: msg.role === 'user' ? 'user' : 'model',
        parts: [{ text: msg.text }]
      })),
      {
        role: 'user',
        parts: [{ text: message }]
      }
    ];

    for (let step = 0; step < 5; step++) {
      const response = await ai.models.generateContent({
        model: MODEL_NAME,
        contents,
        config: {
          systemInstruction: dynamicInstruction,
          tools: jarvisTools,
          temperature: 0.7
        }
      });

      const functionCalls = response.functionCalls;

      if (!functionCalls || functionCalls.length === 0) {
        return res.json({ reply: response.text || 'Command completed, Sir.' });
      }

      const modelParts = functionCalls.map((fc) => ({ functionCall: fc }));
      contents.push({
        role: 'model',
        parts: modelParts
      });

      const responseParts = [];
      for (const fc of functionCalls) {
        let result;
        try {
          result = await executeToolCall(fc);
        } catch (toolErr) {
          result = { error: toolErr.message || 'Tool execution failed' };
        }

        responseParts.push({
          functionResponse: {
            name: fc.name,
            response: result
          }
        });
      }

      contents.push({
        role: 'user',
        parts: responseParts
      });
    }

    res.status(500).json({ error: 'Maximum tool-calling steps exceeded.' });
  } catch (error) {
    console.error('JARVIS Backend Error:', error);
    res.status(500).json({
      error: 'Neural link or external tool interrupted. Please check logs and API quota.'
    });
  }
});

app.listen(PORT, () => {
  console.log(`JARVIS core online at http://localhost:${PORT} using ${MODEL_NAME}`);
});
