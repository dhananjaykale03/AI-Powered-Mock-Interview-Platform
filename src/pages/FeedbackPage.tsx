import { useParams, Link, Navigate } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { motion } from "framer-motion";
import { Star, Calendar, Loader2, AlertCircle } from "lucide-react";
import { useEffect, useState, useCallback, useRef } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/context/AuthContext";

type ScoreCategory = {
  name: string;
  score: number;
  comment: string;
};

interface QuestionFeedback {
  question: string;
  score: number;
  feedback: string;
  improvedAnswer: string;
}

interface Feedback {
  total_score: number;
  category_scores: ScoreCategory[];
  strengths: string[];
  areas_for_improvement: string[];
  final_assessment: string;
  question_feedback?: QuestionFeedback[];
  created_at: string;
}

interface InterviewData {
  role: string;
  questions: string[];
  answers: string[];
  completed: boolean;
}

interface GeneratedFeedback {
  totalScore: number;
  categoryScores: ScoreCategory[];
  strengths: string[];
  areasForImprovement: string[];
  finalAssessment: string;
  questionFeedback: QuestionFeedback[];
  createdAt?: string;
}

const FEEDBACK_LOGIC_UPDATED_AT = new Date("2026-05-01T04:54:00.000Z").getTime();

const getAttemptedAnswerCount = (answers: string[]) =>
  answers.filter((answer) => typeof answer === "string" && answer.trim() && !/^\[no answer provided\]$/i.test(answer.trim())).length;

const normalizeStoredFeedback = (row: any): Feedback => ({
  total_score: Number(row?.total_score || 0),
  category_scores: Array.isArray(row?.category_scores) ? row.category_scores : [],
  strengths: Array.isArray(row?.strengths) ? row.strengths : [],
  areas_for_improvement: Array.isArray(row?.areas_for_improvement) ? row.areas_for_improvement : [],
  final_assessment: typeof row?.final_assessment === "string" ? row.final_assessment : "",
  question_feedback: Array.isArray(row?.question_feedback) ? row.question_feedback : [],
  created_at: typeof row?.created_at === "string" ? row.created_at : new Date().toISOString(),
});

const FeedbackPage = () => {
  const { id } = useParams<{ id: string }>();
  const { user } = useAuth();
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [interview, setInterview] = useState<InterviewData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const regenerationAttemptedRef = useRef(false);

  const fetchInterview = useCallback(async () => {
    if (!id || !user) return null;

    const { data, error: interviewError } = await supabase
      .from("interviews")
      .select("role, questions, answers, completed")
      .eq("id", id)
      .eq("user_id", user.id)
      .maybeSingle();

    if (interviewError) throw interviewError;

    const normalized = data
      ? ({
          role: data.role,
          questions: Array.isArray(data.questions) ? (data.questions as string[]) : [],
          answers: Array.isArray(data.answers) ? (data.answers as string[]) : [],
          completed: Boolean(data.completed),
        } as InterviewData)
      : null;

    setInterview(normalized);
    return normalized;
  }, [id, user]);

  const fetchStoredFeedback = useCallback(async () => {
    if (!id || !user) return null;

    const { data, error: feedbackError } = await supabase
      .from("feedback")
      .select("*")
      .eq("interview_id", id)
      .eq("user_id", user.id)
      .order("created_at", { ascending: false })
      .limit(1);

    if (feedbackError) throw feedbackError;
    return data?.[0] ? normalizeStoredFeedback(data[0]) : null;
  }, [id, user]);

  const upsertGeneratedFeedback = useCallback(
    async (generated: GeneratedFeedback) => {
      if (!id || !user) throw new Error("Missing interview context");

      const payload: any = {
        interview_id: id,
        user_id: user.id,
        total_score: generated.totalScore || 0,
        category_scores: generated.categoryScores || [],
        strengths: generated.strengths || [],
        areas_for_improvement: generated.areasForImprovement || [],
        final_assessment: generated.finalAssessment || "",
        question_feedback: generated.questionFeedback || [],
        created_at: generated.createdAt || new Date().toISOString(),
      };

      const { data: existingRows, error: findError } = await supabase
        .from("feedback")
        .select("id")
        .eq("interview_id", id)
        .eq("user_id", user.id)
        .limit(1);

      if (findError) throw findError;

      if (existingRows && existingRows.length > 0) {
        const { error: updateError } = await supabase
          .from("feedback")
          .update(payload)
          .eq("id", existingRows[0].id)
          .eq("user_id", user.id);

        if (updateError) throw updateError;
      } else {
        const { error: insertError } = await supabase.from("feedback").insert(payload);
        if (insertError) throw insertError;
      }

      return normalizeStoredFeedback({
        ...payload,
        created_at: generated.createdAt || new Date().toISOString(),
      });
    },
    [id, user]
  );

  const generateMissingFeedback = useCallback(
    async (session: InterviewData) => {
      const attemptedAnswerCount = getAttemptedAnswerCount(session.answers);
      if (attemptedAnswerCount === 0) {
        throw new Error("This interview has no saved answers yet.");
      }

      const { data, error: generateError } = await supabase.functions.invoke("generate-feedback", {
        body: {
          role: session.role,
          questions: session.questions,
          answers: session.answers,
        },
      });

      if (generateError) throw generateError;
      if (data?.error) throw new Error(data.error);

      const savedFeedback = await upsertGeneratedFeedback(data as GeneratedFeedback);
      setFeedback(savedFeedback);
      return savedFeedback;
    },
    [upsertGeneratedFeedback]
  );

  useEffect(() => {
    if (!id || !user) {
      setLoading(false);
      return;
    }

    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let attempts = 0;
    const maxAttempts = 6;

    const waitForStoredFeedback = async () => {
      const storedFeedback = await fetchStoredFeedback();
      if (cancelled) return;

      if (storedFeedback) {
        setFeedback(storedFeedback);
        setError(null);
        setLoading(false);
        return;
      }

      if (attempts < maxAttempts) {
        attempts += 1;
        timer = setTimeout(() => {
          waitForStoredFeedback();
        }, 2000);
        return;
      }

      setError("Feedback is not ready yet. Please retry in a moment.");
      setLoading(false);
    };

    const loadFeedback = async () => {
      try {
        const session = await fetchInterview();
        if (cancelled) return;

        if (!session) {
          setError("Interview not found.");
          setLoading(false);
          return;
        }

        const storedFeedback = await fetchStoredFeedback();
        if (cancelled) return;

        const expectedQuestionCount = Math.min(session.questions.length, getAttemptedAnswerCount(session.answers));
        const storedQuestionFeedbackCount = Array.isArray(storedFeedback?.question_feedback)
          ? storedFeedback.question_feedback.length
          : 0;
        const storedFeedbackIsStale = storedFeedback?.created_at
          ? new Date(storedFeedback.created_at).getTime() < FEEDBACK_LOGIC_UPDATED_AT
          : false;
        const requiresRegeneration =
          storedFeedbackIsStale ||
          session.answers.length > session.questions.length ||
          (storedFeedback !== null && storedQuestionFeedbackCount !== expectedQuestionCount);

        if (storedFeedback && !requiresRegeneration) {
          setFeedback(storedFeedback);
          setError(null);
          setLoading(false);
          return;
        }

        const attemptedAnswerCount = getAttemptedAnswerCount(session.answers);
        if (attemptedAnswerCount > 0 && !regenerationAttemptedRef.current) {
          regenerationAttemptedRef.current = true;
          try {
            await generateMissingFeedback(session);
            if (!cancelled) {
              setError(null);
              setLoading(false);
            }
            return;
          } catch (generationError) {
            console.error("Feedback regeneration error:", generationError);
          }
        }

        await waitForStoredFeedback();
      } catch (err: any) {
        console.error("Feedback fetch error:", err);
        if (!cancelled) {
          setError(err.message || "Failed to load feedback");
          setLoading(false);
        }
      }
    };

    loadFeedback();

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [id, user, fetchInterview, fetchStoredFeedback, generateMissingFeedback]);

  if (!id && !loading) return <Navigate to="/history" replace />;

  if (loading) {
    return (
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        className="flex flex-col items-center justify-center gap-6 min-h-[60vh]"
      >
        <div className="relative">
          <div className="w-20 h-20 rounded-full neon-gradient-bg opacity-20 animate-ping absolute inset-0" />
          <div className="w-20 h-20 rounded-full neon-gradient-bg flex items-center justify-center relative">
            <Loader2 size={32} className="text-primary-foreground animate-spin" />
          </div>
        </div>
        <div className="text-center">
          <h2 className="text-xl font-display">Analyzing your interview...</h2>
          <p className="text-sm text-muted-foreground mt-2">Generating detailed feedback for each selected answer</p>
        </div>
      </motion.div>
    );
  }

  if (error || !feedback) {
    return (
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        className="flex flex-col items-center justify-center gap-6 min-h-[60vh]"
      >
        <AlertCircle size={48} className="text-destructive" />
        <h2 className="text-xl">Feedback Unavailable</h2>
        <p className="text-sm text-muted-foreground text-center max-w-md">{error || "Something went wrong"}</p>
        <div className="flex gap-3">
          <Button variant="outline" asChild>
            <Link to="/history">View History</Link>
          </Button>
          <Button onClick={() => window.location.reload()}>Retry</Button>
        </div>
      </motion.div>
    );
  }

  const roleName = interview?.role || "Interview";
  const formattedDate = new Date(feedback.created_at).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });

  const categoryScores = Array.isArray(feedback.category_scores) ? feedback.category_scores : [];
  const strengths = Array.isArray(feedback.strengths) ? feedback.strengths : [];
  const areasForImprovement = Array.isArray(feedback.areas_for_improvement) ? feedback.areas_for_improvement : [];
  const questionFeedback = Array.isArray(feedback.question_feedback) ? feedback.question_feedback : [];

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.5 }}
      className="flex flex-col gap-8 max-w-3xl mx-auto pb-12"
    >
      <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.1 }}>
        <h1 className="text-2xl md:text-3xl font-bold text-foreground leading-tight">
          Feedback on the Interview - <span className="capitalize">{roleName}</span> Interview
        </h1>
        <div className="flex flex-wrap items-center gap-4 mt-3 text-sm text-muted-foreground">
          <span className="flex items-center gap-1.5">
            <Star size={16} className="text-primary" />
            Overall Impression: <strong className="text-foreground">{feedback.total_score}/100</strong>
          </span>
          <span className="flex items-center gap-1.5">
            <Calendar size={16} />
            {formattedDate}
          </span>
        </div>
      </motion.div>

      <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.2 }}>
        <p className="text-muted-foreground leading-relaxed">{feedback.final_assessment}</p>
      </motion.div>

      <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.3 }}>
        <h2 className="text-xl md:text-2xl font-bold text-foreground mb-5">Breakdown of the Interview:</h2>
        <div className="flex flex-col gap-6">
          {categoryScores.map((cat, i) => (
            <motion.div
              key={`${cat.name}-${i}`}
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.4 + i * 0.08 }}
            >
              <h3 className="font-bold text-foreground">
                {i + 1}. {cat.name} ({cat.score}/100)
              </h3>
              <p className="text-muted-foreground mt-1 leading-relaxed text-sm">{cat.comment}</p>
            </motion.div>
          ))}
        </div>
      </motion.div>

      {questionFeedback.length > 0 && (
        <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.7 }}>
          <h2 className="text-xl md:text-2xl font-bold text-foreground mb-5">Question-by-Question Analysis:</h2>
          <div className="flex flex-col gap-6">
            {questionFeedback.map((qf, i) => (
              <motion.div
                key={`${qf.question}-${i}`}
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: 0.8 + i * 0.06 }}
                className="glass-card p-5"
              >
                <h3 className="font-bold text-foreground text-sm">Q{i + 1}: {qf.question}</h3>
                <div className="flex items-center gap-2 mt-1 mb-2">
                  <span className="text-xs font-semibold text-primary">Score: {qf.score}/100</span>
                </div>
                <p className="text-sm text-muted-foreground leading-relaxed">{qf.feedback}</p>
                <div className="mt-3 p-3 rounded-lg bg-primary/5 border border-primary/10">
                  <p className="text-xs font-semibold text-primary mb-1">💡 Improved Answer Suggestion:</p>
                  <p className="text-xs text-muted-foreground leading-relaxed">{qf.improvedAnswer}</p>
                </div>
              </motion.div>
            ))}
          </div>
        </motion.div>
      )}

      <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.9 }}>
        <h2 className="text-xl md:text-2xl font-bold text-foreground mb-3">Strengths</h2>
        <ul className="list-disc list-inside space-y-1.5">
          {strengths.map((strength, i) => (
            <li key={`${strength}-${i}`} className="text-muted-foreground text-sm">{strength}</li>
          ))}
        </ul>
      </motion.div>

      <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 1.0 }}>
        <h2 className="text-xl md:text-2xl font-bold text-foreground mb-3">Areas for Improvement</h2>
        <ul className="list-disc list-inside space-y-1.5">
          {areasForImprovement.map((area, i) => (
            <li key={`${area}-${i}`} className="text-muted-foreground text-sm">{area}</li>
          ))}
        </ul>
      </motion.div>

      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 1.1 }}
        className="flex gap-4 justify-center flex-wrap pt-4"
      >
        <Button variant="outline" className="flex-1 max-w-[200px]" asChild>
          <Link to="/home">Back to dashboard</Link>
        </Button>
        <Button className="flex-1 max-w-[200px] btn-primary" asChild>
          <Link to="/interview">Retake Interview</Link>
        </Button>
      </motion.div>
    </motion.div>
  );
};

export default FeedbackPage;
