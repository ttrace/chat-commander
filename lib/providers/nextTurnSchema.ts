const UTTERANCE_DESCRIPTION =
  "今回の発言（出力言語の自然文）。会議に出す台詞そのもの。";
const NEXT_SPEAKER_DESCRIPTION =
  "次の発言者のID。例: commander, drone_op_1 など";
const DURATION_DESCRIPTION = "発言にかかる想定時間（秒）";

type NextTurnSchemaOptions = {
  speakerPattern?: string;
  includeDuration?: boolean;
  withMeta?: boolean;
};

export function createJsonSchema(options: NextTurnSchemaOptions = {}) {
  const {
    speakerPattern,
    includeDuration = true,
    withMeta = false,
  } = options;

  const required = ["utterance", "next_speaker"];
  const properties: Record<string, any> = {
    utterance: {
      type: "string",
      description: UTTERANCE_DESCRIPTION,
    },
    next_speaker: {
      type: "string",
      description: NEXT_SPEAKER_DESCRIPTION,
      ...(speakerPattern ? { pattern: "^(" + speakerPattern + ")$" } : {}),
    },
  };

  if (includeDuration) {
    required.push("duration");
    properties.duration = {
      type: "string",
      description: DURATION_DESCRIPTION,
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
  const { speakerPattern, includeDuration = true } = options;
  const required = ["utterance", "next_speaker"];
  const properties: Record<string, any> = {
    utterance: {
      type: geminiType.STRING,
      description: UTTERANCE_DESCRIPTION,
    },
    next_speaker: {
      type: geminiType.STRING,
      description: NEXT_SPEAKER_DESCRIPTION,
      ...(speakerPattern ? { pattern: "^(" + speakerPattern + ")$" } : {}),
    },
  };

  if (includeDuration) {
    required.push("duration");
    properties.duration = {
      type: geminiType.STRING,
      description: DURATION_DESCRIPTION,
    };
  }

  return {
    type: geminiType.OBJECT,
    properties,
    required,
  };
}
