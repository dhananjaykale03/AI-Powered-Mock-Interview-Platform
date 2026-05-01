import { serve } from "https://deno.land/std@0.168.0/http/server.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

const defaultCategoryNames = [
  "Communication Skills",
  "Technical Knowledge",
  "Problem Solving",
  "Confidence & Clarity",
  "Cultural Fit",
];

const clampScore = (value: unknown, fallback = 0) => {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return fallback;
  return Math.max(0, Math.min(100, Math.round(numeric)));
};

const normalizeStringArray = (value: unknown, fallback: string[]) => {
  const items = Array.isArray(value)
    ? value
        .map((item) => (typeof item === "string" ? item.trim() : ""))
        .filter(Boolean)
        .slice(0, 5)
    : [];

  return items.length > 0 ? items : fallback;
};

const hasUsableScore = (value: unknown) => Number.isFinite(Number(value));

const extractKeywords = (text: string) => {
  const stopWords = new Set([
    "what", "when", "where", "which", "with", "your", "you", "have", "that", "this", "from", "about", "into",
    "using", "would", "could", "should", "tell", "describe", "explain", "interview", "question", "answer",
  ]);

  return new Set(
    text
      .toLowerCase()
      .replace(/[^a-z0-9\s-]/g, " ")
      .split(/\s+/)
      .filter((word) => word.length >= 4 && !stopWords.has(word))
      .slice(0, 24)
  );
};

const sentenceCount = (text: string) => text.split(/[.!?]+/).map((item) => item.trim()).filter(Boolean).length;

const isAttemptedAnswer = (answer: unknown) => {
  const normalized = typeof answer === "string" ? answer.trim() : "";
  return Boolean(normalized) && !/^\[no answer provided\]$/i.test(normalized);
};

const estimateAnswerScore = (answer: string, question = "") => {
  const normalized = answer.trim();
  if (!normalized || normalized === "[No answer provided]") return 0;

  const wordCount = normalized.split(/\s+/).filter(Boolean).length;
  const questionKeywords = extractKeywords(question);
  const answerKeywords = extractKeywords(normalized);
  const overlapCount = [...questionKeywords].filter((word) => answerKeywords.has(word)).length;
  const technicalSignals = [
    "because", "example", "project", "implemented", "optimized", "debug", "measure", "trade-off",
    "react", "state", "component", "performance", "api", "database", "css", "dom", "render", "testing", "result", "impact",
  ].filter((term) => normalized.toLowerCase().includes(term)).length;

  const lengthScore = wordCount < 4 ? 14 : wordCount < 12 ? 32 : wordCount < 30 ? 50 : wordCount < 70 ? 66 : 78;
  const relevanceBonus = questionKeywords.size === 0 ? 0 : Math.min(overlapCount * 3, 12);
  const relevancePenalty = questionKeywords.size > 0 && overlapCount === 0 && wordCount < 35 ? 10 : 0;
  const specificityBonus = Math.min(technicalSignals * 4, 16) + (/\d|%|\b(first|second|finally|therefore|however)\b/i.test(normalized) ? 4 : 0);

  return clampScore(lengthScore + relevanceBonus + specificityBonus - relevancePenalty, lengthScore);
};

const calibrateQuestionScore = (score: unknown, question: string, answer: string) => {
  const localScore = estimateAnswerScore(answer, question);
  if (!hasUsableScore(score)) return localScore;

  const aiScore = clampScore(score, localScore);
  const missingOrTiny = !answer.trim() || answer.trim() === "[No answer provided]" || answer.trim().split(/\s+/).length < 4;

  if (missingOrTiny) return Math.min(aiScore, localScore);
  if (localScore >= 55 && aiScore < 25) return Math.min(localScore, 74);
  if (localScore <= 24 && aiScore > 55) return Math.max(localScore, 24);
  return aiScore;
};

const buildInterviewInput = (questions: string[], answers: string[]) => {
  const pairedTranscript = questions
    .map((question, index) => `Q${index + 1}: ${question}\nRecorded A${index + 1}: ${answers[index] ?? "[No answer provided]"}`)
    .join("\n\n");

  if (answers.length > questions.length) {
    const questionList = questions.map((question, index) => `Q${index + 1}: ${question}`).join("\n");
    const fragmentList = answers.map((answer, index) => `F${index + 1}: ${answer}`).join("\n");

    return [
      "Selected Interview Questions:",
      questionList,
      "",
      "Candidate Answer Fragments (chronological order):",
      fragmentList,
      "",
      "Important: These answer fragments may come from speech-to-text chunks of longer answers. Reconstruct the most likely complete answer for each selected question by grouping related fragments in chronological order before you score or write feedback.",
    ].join("\n");
  }

  return [
    pairedTranscript,
    "",
    "Important: Recorded answers can occasionally be shifted by voice/text capture timing. If a recorded answer clearly answers a different selected question, align it to that selected question before scoring. If no answer matches a selected question, treat that question as missing or irrelevant. Never evaluate questions outside the selected list.",
  ].join("\n");
};

const normalizeCategoryScores = (value: unknown, fallbackScore: number) => {
  const items = Array.isArray(value) ? value : [];

  return defaultCategoryNames.map((fallbackName, index) => {
    const item = items[index] as Record<string, unknown> | undefined;
    const name = typeof item?.name === "string" && item.name.trim() ? item.name.trim() : fallbackName;
    const comment =
      typeof item?.comment === "string" && item.comment.trim()
        ? item.comment.trim()
        : `Limited evidence was available to fully assess ${name.toLowerCase()}.`;

    return {
      name,
      score: hasUsableScore(item?.score) ? clampScore(item?.score, fallbackScore) : fallbackScore,
      comment,
    };
  });
};

const normalizeQuestionFeedback = (value: unknown, pairedQuestions: string[], pairedAnswers: string[]) => {
  const items = Array.isArray(value) ? value : [];

  return pairedQuestions.map((question, index) => {
    const item = items[index] as Record<string, unknown> | undefined;
    const feedback =
      typeof item?.feedback === "string" && item.feedback.trim()
        ? item.feedback.trim()
        : "The answer addressed the question, but it needs more depth, clarity, and specific examples.";
    const improvedAnswer =
      typeof item?.improvedAnswer === "string" && item.improvedAnswer.trim()
        ? item.improvedAnswer.trim()
        : "Add a clearer structure, explain your reasoning, and include one concrete example from experience.";

    return {
      question,
      score: calibrateQuestionScore(item?.score, question, pairedAnswers[index] ?? ""),
      feedback,
      improvedAnswer,
    };
  });
};

const recalibrateCategories = (categories: ReturnType<typeof normalizeCategoryScores>, answerAverage: number) => {
  return categories.map((category) => ({
    ...category,
    score: clampScore(Math.round((category.score * 0.65) + (answerAverage * 0.35)), answerAverage),
  }));
};

const buildFallbackText = ({ question, answer, score }: { question: string; answer: string; score: number }) => {
  const shortAnswer = answer && answer !== "[No answer provided]" ? `"${answer.slice(0, 140)}${answer.length > 140 ? "..." : ""}"` : "no saved answer";

  return {
    feedback: `Your response to "${question}" was evaluated from the saved answer: ${shortAnswer}. The score reflects relevance, detail, structure, and whether you gave concrete evidence instead of a very short or generic reply.`,
    improvedAnswer: `Start by directly answering the question, then add one specific example from a project or real situation. Explain what action you took, why it mattered, and what result it created. A stronger answer should include measurable impact or a clear technical/business decision.`,
    strength: score >= 70
      ? `Gave a reasonably complete answer for "${question}" with enough detail to assess the response.`
      : `Stayed engaged with "${question}" and provided an answer that can be improved further.`,
    improvement: score >= 70
      ? `Add more measurable outcomes and sharper structure to make the answer to "${question}" stronger.`
      : `Give a fuller, more specific response to "${question}" with an example, reasoning, and result.`,
  };
};

const buildRequestBody = ({
  role,
  language,
  qaPairs,
  pairCount,
  compactMode,
}: {
  role: string;
  language: string;
  qaPairs: string;
  pairCount: number;
  compactMode: boolean;
}) => {
  const brevityInstruction = compactMode
    ? " Keep every category comment to 3 sentences, answer feedback to 2 sentences, and improved answer to 3 sentences."
    : "";

  return {
    model: "google/gemini-3-flash-preview",
    max_tokens: compactMode ? 6000 : 12000,
    temperature: 0.3,
    messages: [
      {
        role: "system",
        content: `You are an expert interview coach and evaluator. Analyze the following interview transcript and provide detailed, actionable feedback. IMPORTANT: Write ALL feedback text (comments, strengths, improvements, assessment, improved answers) in ${language} language.${brevityInstruction}

Scoring rules:
- Evaluate ONLY the selected questions that are provided.
- First align answers to questions by meaning. If an answer clearly belongs to another selected question, score it against the matching selected question instead of blindly using transcript order.
- Do not punish a correct answer only because capture order shifted; do punish selected questions that have no matching answer.
- Score each answer using relevance, factual correctness, completeness, clarity, structure, and specificity.
- Use the full 0-100 scale fairly. Scores below 30 are only for missing, irrelevant, or clearly incorrect answers. Scores in the 50-70 range are for partially correct answers with limited depth. Scores above 80 require strong, accurate, and well-supported answers.
- Base strengths and areas for improvement only on evidence from the candidate's actual answers.
- If the input contains fragmented answer chunks, first reconstruct the most likely full answer for each selected question before evaluating it.

Category comment rules (VERY IMPORTANT):
- Each category comment MUST be 3-5 sentences long with specific detail.
- Reference the candidate's actual words, phrases, or specific answers as examples in your comments.
- For example: "The candidate's responses were often brief and lacked clarity, such as responding with just 'Yes' or 'Uh-huh'. For example, when asked about X, the assistant had to explain it instead of the candidate providing a clear example."
- Do NOT write generic one-line comments like "Good performance" or "Needs improvement". Every comment must cite evidence from the transcript.

Question feedback rules:
- Return exactly ${pairCount} questionFeedback items, one for each selected question, in the same order as the selected questions.
- Each question feedback MUST be 2-4 sentences explaining what was good/bad about the specific answer with concrete examples.
- Each improved answer suggestion MUST be 3-5 sentences showing what a strong answer would look like.

Strengths and Areas for Improvement:
- Provide 3-5 specific strengths with concrete evidence from answers.
- Provide 3-5 specific areas for improvement with actionable advice.

Final assessment:
- Write a comprehensive 3-5 sentence overall assessment that summarizes the candidate's performance, highlights key patterns, and gives a clear recommendation.

You MUST respond using the "generate_feedback" tool/function provided. Do not respond with plain text.`,
      },
      {
        role: "user",
        content: `Role: ${role}
Selected question count: ${pairCount}

Interview Content:
${qaPairs}

Evaluate the candidate's performance thoroughly. Be very specific — quote or paraphrase the candidate's actual answers when giving feedback. If one recorded answer answers a different selected question, align it by meaning and mention that alignment in feedback when useful. Each category comment must be 3-5 detailed sentences with examples. Return exactly ${pairCount} questionFeedback items for the selected questions only.`,
      },
    ],
    tools: [
      {
        type: "function",
        function: {
          name: "generate_feedback",
          description: "Generate structured interview feedback with scores and actionable insights",
          strict: true,
          parameters: {
            type: "object",
            properties: {
              totalScore: {
                type: "number",
                description: "Overall score from 0-100 based on the interview performance",
              },
              categoryScores: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    name: { type: "string", description: "Category name" },
                    score: { type: "number", description: "Score from 0-100" },
                    comment: { type: "string", description: "3-5 sentence detailed feedback for this category, citing specific examples from the candidate's answers. Reference actual phrases or responses." },
                  },
                  required: ["name", "score", "comment"],
                  additionalProperties: false,
                },
                description: "Exactly 5 category scores",
              },
              strengths: {
                type: "array",
                items: { type: "string" },
                description: "3-5 specific strengths observed in the interview",
              },
              areasForImprovement: {
                type: "array",
                items: { type: "string" },
                description: "3-5 specific, actionable areas for improvement",
              },
              finalAssessment: {
                type: "string",
                description: "A comprehensive 3-5 sentence assessment summarizing the candidate's overall performance, key patterns observed, and a clear recommendation for improvement",
              },
              questionFeedback: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    question: { type: "string" },
                    score: { type: "number", description: "Score 0-100 for this specific answer" },
                    feedback: { type: "string", description: "2-4 sentence specific feedback explaining what was good or bad about this answer, referencing what the candidate actually said" },
                    improvedAnswer: { type: "string", description: "3-5 sentence model answer showing what a strong response would include with specific points and examples" },
                  },
                  required: ["question", "score", "feedback", "improvedAnswer"],
                  additionalProperties: false,
                },
                description: "Per-question feedback for each answered question",
              },
            },
            required: ["totalScore", "categoryScores", "strengths", "areasForImprovement", "finalAssessment", "questionFeedback"],
            additionalProperties: false,
          },
        },
      },
    ],
    tool_choice: { type: "function", function: { name: "generate_feedback" } },
  };
};

const requestFeedback = async ({
  apiKey,
  role,
  language,
  qaPairs,
  pairCount,
  compactMode,
}: {
  apiKey: string;
  role: string;
  language: string;
  qaPairs: string;
  pairCount: number;
  compactMode: boolean;
}) => {
  const response = await fetch("https://ai.gateway.lovable.dev/v1/chat/completions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(buildRequestBody({ role, language, qaPairs, pairCount, compactMode })),
  });

  if (!response.ok) {
    if (response.status === 429) {
      return new Response(JSON.stringify({ error: "Rate limit exceeded. Please try again in a moment." }), {
        status: 429,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    if (response.status === 402) {
      return new Response(JSON.stringify({ error: "AI usage limit reached. Please add credits to continue." }), {
        status: 402,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const errorText = await response.text();
    console.error("AI gateway error:", response.status, errorText);
    throw new Error(`AI gateway error [${response.status}]`);
  }

  return response.json();
};

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const LOVABLE_API_KEY = Deno.env.get("LOVABLE_API_KEY");
    if (!LOVABLE_API_KEY) {
      throw new Error("LOVABLE_API_KEY is not configured");
    }

    const { role = "Interview", questions, answers, language = "English" } = await req.json();

    const normalizedQuestions = Array.isArray(questions)
      ? questions.map((item) => (typeof item === "string" ? item.trim() : "")).filter(Boolean)
      : [];
    const normalizedAnswers = Array.isArray(answers)
      ? answers.map((item) => (typeof item === "string" ? item.trim() : ""))
      : [];
    const pairCount = normalizedQuestions.length;

    if (pairCount === 0 || normalizedAnswers.length === 0) {
      return new Response(JSON.stringify({ error: "Questions and answers are required" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const attemptedPairs = normalizedQuestions
      .map((question, index) => ({ question, answer: normalizedAnswers[index] ?? "" }))
      .filter((pair) => isAttemptedAnswer(pair.answer));

    if (attemptedPairs.length === 0) {
      return new Response(JSON.stringify({ error: "No attempted answers were found for scoring" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const pairedQuestions = attemptedPairs.map((pair) => pair.question);
    const pairedAnswers = attemptedPairs.map((pair) => pair.answer);
    const qaPairs = buildInterviewInput(pairedQuestions, pairedAnswers);
    const attemptedCount = pairedQuestions.length;

    let payload = await requestFeedback({
      apiKey: LOVABLE_API_KEY,
      role,
      language,
      qaPairs,
      pairCount: attemptedCount,
      compactMode: false,
    });

    let functionArguments = payload?.choices?.[0]?.message?.tool_calls?.[0]?.function?.arguments;
    let finishReason = payload?.choices?.[0]?.finish_reason;

    if (!functionArguments || finishReason === "length" || finishReason === "MAX_TOKENS") {
      payload = await requestFeedback({
        apiKey: LOVABLE_API_KEY,
        role,
        language,
        qaPairs,
        pairCount: attemptedCount,
        compactMode: true,
      });
      functionArguments = payload?.choices?.[0]?.message?.tool_calls?.[0]?.function?.arguments;
      finishReason = payload?.choices?.[0]?.finish_reason;
    }

    if (!functionArguments) {
      console.error("No tool call in response:", JSON.stringify(payload));
      throw new Error("AI did not return structured feedback");
    }

    let parsedFeedback: Record<string, unknown>;
    try {
      parsedFeedback = JSON.parse(functionArguments);
    } catch (parseError) {
      console.error("Failed to parse feedback JSON:", functionArguments, "finish_reason:", finishReason, parseError);
      throw new Error("AI returned incomplete feedback. Please try again.");
    }

    const questionFeedback = normalizeQuestionFeedback(parsedFeedback.questionFeedback, pairedQuestions, pairedAnswers).map((item, index) => {
      const fallback = buildFallbackText({ question: item.question, answer: pairedAnswers[index] ?? "", score: item.score });
      const feedbackIsTooShort = sentenceCount(item.feedback) < 2 || item.feedback.trim().length < 80;
      const improvedIsTooShort = sentenceCount(item.improvedAnswer) < 3 || item.improvedAnswer.trim().length < 120;

      return {
        ...item,
        feedback: feedbackIsTooShort ? fallback.feedback : item.feedback,
        improvedAnswer: improvedIsTooShort ? fallback.improvedAnswer : item.improvedAnswer,
      };
    });
    const answerAverage = questionFeedback.length
      ? Math.round(questionFeedback.reduce((sum, item) => sum + item.score, 0) / questionFeedback.length)
      : Math.round(pairedAnswers.reduce((sum, answer, index) => sum + estimateAnswerScore(answer, pairedQuestions[index] ?? ""), 0) / pairedAnswers.length);
    const categoryScores = recalibrateCategories(normalizeCategoryScores(parsedFeedback.categoryScores, answerAverage), answerAverage);
    const categoryAverage = categoryScores.length
      ? Math.round(categoryScores.reduce((sum, item) => sum + item.score, 0) / categoryScores.length)
      : answerAverage;
    const calculatedTotalScore = clampScore(Math.round((answerAverage * 0.7) + (categoryAverage * 0.3)), answerAverage);
    const fallbackDetails = questionFeedback.map((item, index) =>
      buildFallbackText({ question: item.question, answer: pairedAnswers[index] ?? "", score: item.score })
    );

    const feedback = {
      totalScore: calculatedTotalScore,
      categoryScores,
      strengths: normalizeStringArray(
        parsedFeedback.strengths,
        fallbackDetails.map((item) => item.strength).slice(0, 3)
      ),
      areasForImprovement: normalizeStringArray(
        parsedFeedback.areasForImprovement,
        fallbackDetails.map((item) => item.improvement).slice(0, 3)
      ),
      finalAssessment:
        typeof parsedFeedback.finalAssessment === "string" && parsedFeedback.finalAssessment.trim()
          ? parsedFeedback.finalAssessment.trim()
          : `You completed ${questionFeedback.length} selected question${questionFeedback.length === 1 ? "" : "s"} with an overall score of ${calculatedTotalScore}/100. This score is calculated from the saved answers for the selected questions, weighted mostly by the question-by-question performance. To improve, give fuller answers with clear examples, reasoning, and measurable results.`,
      questionFeedback,
    };

    return new Response(
      JSON.stringify({
        ...feedback,
        id: `f-${Date.now()}`,
        createdAt: new Date().toISOString(),
      }),
      { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  } catch (error) {
    console.error("generate-feedback error:", error);
    return new Response(JSON.stringify({ error: error instanceof Error ? error.message : "Unknown error" }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
