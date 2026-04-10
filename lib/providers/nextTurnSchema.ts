const UTTERANCE_DESCRIPTION =
  "今回の発言（出力言語の自然文）。会議に出す台詞そのもの。";
const NEXT_SPEAKERS_DESCRIPTION =
  "次の発言者IDの優先順配列。1番目が第一候補、2番目が代替候補。";
const DURATION_DESCRIPTION = "発言にかかる想定時間（秒）";
const GOAL_SCORE_DESCRIPTION = "任務目標への到達度(%)。0から100の数値で返す。";

type NextTurnSchemaOptions = {
  speakerPattern?: string;
  includeDuration?: boolean;
  includeGoalScore?: boolean;
  withMeta?: boolean;
  requireAppliedDirectiveId?: boolean;
  appliedDirectiveId?: string;
};

function escapeRegex(str: string) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function createJsonSchema(options: NextTurnSchemaOptions = {}) {
  const {
    speakerPattern,
    includeDuration = true,
    includeGoalScore = true,
    withMeta = false,
    requireAppliedDirectiveId = false,
    appliedDirectiveId,
  } = options;

  const required = ["utterance", "next_speakers"];
  const properties: Record<string, any> = {
    utterance: {
      type: "string",
      description: UTTERANCE_DESCRIPTION,
    },
    next_speakers: {
      type: "array",
      description: NEXT_SPEAKERS_DESCRIPTION,
      minItems: 1,
      maxItems: 2,
      items: {
        type: "string",
        ...(speakerPattern ? { pattern: "^(" + speakerPattern + ")$" } : {}),
      },
    },
  };

  if (includeDuration) {
    required.push("duration");
    properties.duration = {
      type: "string",
      description: DURATION_DESCRIPTION,
    };
  }

  if (includeGoalScore) {
    required.push("goal_achievement_score_pct");
    properties.goal_achievement_score_pct = {
      type: "number",
      minimum: 0,
      maximum: 100,
      description: GOAL_SCORE_DESCRIPTION,
    };
  }

  if (requireAppliedDirectiveId) {
    const escapedDirectiveId = escapeRegex(appliedDirectiveId || "42");
    required.push("applied_directive_id");
    properties.applied_directive_id = {
      type: "string",
      description: "適用した上位指示のID。例: 42",
      pattern: `^${escapedDirectiveId}$`,
    };
  }

  const schema = {
    type: "object",
    additionalProperties: false,
    properties,
    required,
  };

  if (!withMeta) return schema;

  return {
    $schema: "http://json-schema.org/draft-07/schema#",
    title: "NextTurnDirective",
    ...schema,
  };
}

export function createOpenAIJsonSchema(options: NextTurnSchemaOptions = {}) {
  return {
    name: "NextTurnDirective",
    strict: true,
    schema: createJsonSchema(options),
  };
}

export function createGeminiSchema(
  geminiType: { OBJECT: unknown; STRING: unknown },
  options: Omit<NextTurnSchemaOptions, "withMeta"> = {}
) {
  const {
    speakerPattern,
    includeDuration = true,
    includeGoalScore = true,
    requireAppliedDirectiveId = false,
    appliedDirectiveId,
  } = options;
  const geminiArrayType = (geminiType as any).ARRAY ?? "array";
  const geminiNumberType = (geminiType as any).NUMBER ?? "number";
  const required = ["utterance", "next_speakers"];
  const properties: Record<string, any> = {
    utterance: {
      type: geminiType.STRING,
      description: UTTERANCE_DESCRIPTION,
    },
    next_speakers: {
      type: geminiArrayType,
      description: NEXT_SPEAKERS_DESCRIPTION,
      minItems: 1,
      maxItems: 2,
      items: {
        type: geminiType.STRING,
        ...(speakerPattern ? { pattern: "^(" + speakerPattern + ")$" } : {}),
      },
    },
  };

  if (includeDuration) {
    required.push("duration");
    properties.duration = {
      type: geminiType.STRING,
      description: DURATION_DESCRIPTION,
    };
  }

  if (includeGoalScore) {
    required.push("goal_achievement_score_pct");
    properties.goal_achievement_score_pct = {
      type: geminiNumberType,
      minimum: 0,
      maximum: 100,
      description: GOAL_SCORE_DESCRIPTION,
    };
  }

  if (requireAppliedDirectiveId) {
    const escapedDirectiveId = escapeRegex(appliedDirectiveId || "42");
    required.push("applied_directive_id");
    properties.applied_directive_id = {
      type: geminiType.STRING,
      description: "適用した上位指示のID。例: 42",
      pattern: `^${escapedDirectiveId}$`,
    };
  }

  return {
    type: geminiType.OBJECT,
    properties,
    required,
  };
}
