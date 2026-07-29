export interface LearnerMemorySnapshot {
  skillNodes?: Array<{
    skillName: string;
    proficiencyLevel: string;
    completedGoals: number;
    totalGoals: number;
  }>;
  portfolio?: Array<{
    title: string;
    courseId: string;
  }>;
}

/** Short prior-memory blurb for the companion system prompt. */
export function buildLearnerMemoryPromptSection(snapshot: LearnerMemorySnapshot | null): string {
  if (!snapshot) {
    return '';
  }

  const skillLines = (snapshot.skillNodes ?? [])
    .slice(0, 5)
    .map(
      (node) =>
        `- ${node.skillName} (${node.proficiencyLevel}, ${node.completedGoals}/${node.totalGoals} goals)`,
    );

  const portfolioLines = (snapshot.portfolio ?? [])
    .slice(0, 3)
    .map((item) => `- shipped: ${item.title || item.courseId}`);

  if (skillLines.length === 0 && portfolioLines.length === 0) {
    return `
LEARNER MEMORY: Fresh learner — no skills or portfolio yet. Do not invent history.`;
  }

  return `
LEARNER MEMORY (durable — use so you do not re-ask what they already did):
${skillLines.length > 0 ? `Skills:\n${skillLines.join('\n')}` : 'Skills: none recorded yet.'}
${portfolioLines.length > 0 ? `Portfolio:\n${portfolioLines.join('\n')}` : ''}`.trimEnd();
}
