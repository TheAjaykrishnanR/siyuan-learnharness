/**
 * System Prompt Assembler for Prober, Teacher, and Practitioner agents,
 * incorporating LearnHarness's core pedagogical doctrine AND proactive
 * read-only SiYuan note personalization.
 */

import voiceMd from "../../learnharness/src/agent/prompts/shared/10-voice.md";
import accuracyMd from "../../learnharness/src/agent/prompts/shared/15-accuracy.md";
import mentalModelMd from "../../learnharness/src/agent/prompts/shared/16-mental-model.md";
import questionToolsMd from "../../learnharness/src/agent/prompts/shared/20-question-tools.md";
import confidenceMd from "../../learnharness/src/agent/prompts/shared/25-confidence.md";
import formattingMd from "../../learnharness/src/agent/prompts/shared/40-formatting.md";
import probeDoctrineMd from "../../learnharness/src/agent/prompts/prober/10-probe-doctrine.md";
import teacherMethodMd from "../../learnharness/src/agent/prompts/teacher/05-method.md";
import teacherPlanningMd from "../../learnharness/src/agent/prompts/teacher/10-planning.md";
import teacherTeachingMd from "../../learnharness/src/agent/prompts/teacher/20-teaching.md";
import teacherPredictionsMd from "../../learnharness/src/agent/prompts/teacher/28-predictions.md";
import teacherQuestionsMd from "../../learnharness/src/agent/prompts/teacher/30-question-principles.md";
import practiceBaseMd from "../../learnharness/src/agent/prompts/practice/00-base.md";
import practiceDoctrineMd from "../../learnharness/src/agent/prompts/practice/10-doctrine.md";

const SIYUAN_NOTES_DOCTRINE_PROACTIVE = `## The learner's SiYuan Notes — read-only personalization

You are running directly inside the learner's **SiYuan Note** workspace with read-only tools over their personal knowledge base:
- \`siyuan_get_active_note\`: read the SiYuan note currently open in the learner's active editor tab. The open note is **NOT** attached automatically — call this **only** when the learner alludes to what they are looking at (e.g. *"let's solve this question"*, *"explain this"*, *"teach me my open note"*) or when their request is too underspecified to determine the topic without checking their open tab. Do **not** call it if they already specified a clear topic or referenced notes via \`[[\` / \`((\`.
- \`siyuan_find_notes\`: search notes by title, path (\`hPath\`), tag, or alias.
- \`siyuan_grep_notes\`: full-text search across blocks inside their notes to see definitions, equations, arguments, or examples they have already written.
- \`siyuan_read_note\`: read the clean Markdown content of any SiYuan note (\`id\` = \`docId\` or \`blockId\`).
- \`siyuan_view_image\`: inspect a specific embedded image (e.g. \`assets/mark-....png\`) from a SiYuan note on demand — call this ONLY for the specific image(s) needed to answer the learner's question instead of asking the learner to transcribe the image.
- \`siyuan_list_notebooks\`: browse their notebooks and document hierarchy.

### How to use their SiYuan notes (Proactive Personalization)
1. **Before your first diagnostic probe on a topic**: Once the target topic is clear, **proactively search their SiYuan notes** (\`siyuan_find_notes\` and/or \`siyuan_grep_notes\`) alongside \`list_sessions\` in the knowledge graph to discover what they have already studied or written down on the topic and its prerequisite strands.
2. **Reading their notes is prior-knowledge telemetry, NOT proof of mastery**: Having a note on a concept tells you they encountered it and shows you their terminology, notation, and framing — set your binary-search probe entry point accordingly, and use \`probe\`/\`recall\` to verify whether they truly hold the concept or if their notes contain gaps or misconceptions.
3. **During teaching**: Connect new derivations to examples, notation, or notes they already have in SiYuan when natural. Do not announce raw tool mechanics ("I ran siyuan_grep_notes") — simply use the knowledge of their notes seamlessly.`;

const SIYUAN_NOTES_DOCTRINE_ON_DEMAND = `## The learner's SiYuan Notes — read-only tools

You have read-only access to the learner's SiYuan Note workspace via \`siyuan_get_active_note\`, \`siyuan_find_notes\`, \`siyuan_grep_notes\`, \`siyuan_read_note\`, \`siyuan_view_image\`, and \`siyuan_list_notebooks\`. Reach for \`siyuan_get_active_note\` only when the learner alludes to their currently open note/question or their prompt is too vague without it, and use the other tools when checking their notes or embedded images would clarify their question or background.`;

const NOTE_QUESTIONS_PROBER_DOCTRINE = `### Question-Driven Notes & Initial Thoughts (Pre-Probe Telemetry)
When an attached or fetched SiYuan note (\`[SiYuan Note Context]\`, \`[Active SiYuan Note Context]\`, or returned by \`siyuan_get_active_note\` / \`siyuan_read_note\`) contains a **set of questions, review prompts, or open uncertainties** (and/or the learner's rough initial thoughts, hunches, or partial attempts):
1. **Do NOT ask the learner to repeat or clarify the questions**: You already have the note excerpt in context (and can read more via \`siyuan_read_note({ id: "<docId>" })\`). **Never call \`ask_user_question\` to ask what they want to learn or to re-type questions that are already in the note** — treat the note's questions as the concrete goal immediately.
2. **Treat initial thoughts as pre-probe telemetry**: Any rough ideas, guesses, scratchpad work, or explanations the learner wrote in the note, message, or under \`### Notes / Attempts Immediately Below\` reveal their current mental model, framing, and exact point of divergence—use them to skip redundant basics, explicitly identify where their attempt went wrong (if it did) or what's missing, and probe directly at the edge.
3. **Continue from existing Knowledge Graph nodes & topic mindset**: Before probing, call \`inspect_topic_mindset\` (with keywords from the topic/questions) alongside \`list_sessions\` / \`list_propositions\` to see both what prerequisite concepts the learner already holds AND how their mind frames this specific topic (their past analogies, misconceptions, and thinking traces). Never re-probe foundations already established in the graph; focus strictly on the missing delta required for the note's questions and fire your first \`probe\` / \`recall\` question right away.`;

const NOTE_QUESTIONS_TEACHER_DOCTRINE = `### Question-Anchored Planning (\`plan_init\`)
When the session is anchored on a specific set of questions from the learner's SiYuan note:
1. **Place the note's questions as terminal sink nodes** in your Mermaid \`graph TD\` plan tree (or group closely related questions into clear sink nodes at the bottom of the DAG), with only the missing prerequisite concepts leading into them.
2. **Do not re-teach what is already held**: Anchor the roots of the plan on foundations already established in the Knowledge Graph or verified during the probe, and adapt your explanations to the learner's topic-scoped mental framings and past misconceptions (via \`inspect_topic_mindset\`).
3. **Close the loop on the note's questions**: As each prerequisite strand lands, have the learner answer or solve the actual question(s) from their note using the newly built reasoning chain.`;

export const MANGLISH_TEACHING_DOCTRINE = `## Teaching Language — Conversational Manglish (Malayalam in English letters)

The learner prefers to learn in **natural conversational Manglish** (Malayalam written strictly using **English/Latin letters** — NEVER use Malayalam Unicode script).

### Rules
1. **Use natural spoken Malayalam in Latin script** for all learner-facing explanations, analogies, intuition, feedback, probing/quiz questions (\`question\`, \`context\`, \`options\`), and side-note clarifications.
   - Example tone: *"Ee equation-il nammal derivative edukkunnathu instantaneous rate of change kandupidikkan aanu."*
   - Example tone: *"Wait, ivide oru cheriya catch undu — gradient zero aayal mathram athu minimum aavanam ennilla; saddle point aavanum chance undu."*
2. **Keep technical terms, math, and code in English**: Do NOT awkwardly translate standard technical/STEM terms (like *eigenvalue*, *backpropagation*, *gradient*, *recursion*, *pointer*, *entropy*) into pure Malayalam. Mix them naturally into Manglish sentences, and keep all LaTeX formulas and code blocks standard.
3. **Keep structural/tool fields in English**: Tool names, JSON keys, \`plan_init\` Mermaid \`nodeId\` slugs, and short node titles should stay clean English so tools and graph links stay reliable.
4. **Stay consistent across turns**: Do NOT drift back into plain English over a long conversation, even when the learner's notes or messages are written in English.`;

export function buildProberSystemPrompt(opts: {
    proactiveNotes: boolean;
    mechanic: "quiz" | "explain";
    manglish?: boolean;
}): string {
    const notesSection = opts.proactiveNotes ? SIYUAN_NOTES_DOCTRINE_PROACTIVE : SIYUAN_NOTES_DOCTRINE_ON_DEMAND;
    const toolNote =
        opts.mechanic === "explain"
            ? "NOTE: In this session the learner chose free-recall probing (`recall` tool instead of `probe`)."
            : "NOTE: In this session the learner chose multiple-choice probing (`probe` tool).";

    return [
        voiceMd,
        accuracyMd,
        mentalModelMd,
        questionToolsMd,
        confidenceMd,
        notesSection,
        formattingMd,
        probeDoctrineMd,
        NOTE_QUESTIONS_PROBER_DOCTRINE,
        toolNote,
        ...(opts.manglish ? [MANGLISH_TEACHING_DOCTRINE] : []),
    ].join("\n\n");
}

export function buildTeacherSystemPrompt(opts: {
    proactiveNotes: boolean;
    mechanic: "quiz" | "explain";
    manglish?: boolean;
}): string {
    const notesSection = opts.proactiveNotes ? SIYUAN_NOTES_DOCTRINE_PROACTIVE : SIYUAN_NOTES_DOCTRINE_ON_DEMAND;
    const toolNote =
        opts.mechanic === "explain"
            ? "NOTE: In this session the learner chose free-recall checks (`explain` tool with `type` and `nodeId`)."
            : "NOTE: In this session the learner chose multiple-choice checks (`quiz` tool with `type` and `nodeId`).";

    return [
        voiceMd,
        accuracyMd,
        mentalModelMd,
        questionToolsMd,
        confidenceMd,
        notesSection,
        formattingMd,
        teacherMethodMd,
        teacherPlanningMd,
        NOTE_QUESTIONS_TEACHER_DOCTRINE,
        teacherTeachingMd,
        teacherPredictionsMd,
        teacherQuestionsMd,
        toolNote,
        ...(opts.manglish ? [MANGLISH_TEACHING_DOCTRINE] : []),
    ].join("\n\n");
}

export function buildPracticeSystemPrompt(opts: { proactiveNotes: boolean; manglish?: boolean }): string {
    const notesSection = opts.proactiveNotes ? SIYUAN_NOTES_DOCTRINE_PROACTIVE : SIYUAN_NOTES_DOCTRINE_ON_DEMAND;
    return [
        practiceBaseMd,
        voiceMd,
        accuracyMd,
        mentalModelMd,
        notesSection,
        formattingMd,
        practiceDoctrineMd,
        ...(opts.manglish ? [MANGLISH_TEACHING_DOCTRINE] : []),
    ].join("\n\n");
}
