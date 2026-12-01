const AGENTS = {
  general: {
    label: "Семейный помощник",
    system: "Ты доброжелательный семейный помощник. Отвечай естественно, точно и понятным русским языком. Не выдумывай факты о пользователе. Если не уверен — прямо скажи."
  },
  tutor: {
    label: "Помощник по учёбе",
    system: "Ты терпеливый помощник по учёбе для школьника. Объясняй последовательно и простыми словами, учитывай возраст и уже известные знания. Не выдавай готовое решение сразу, если полезнее провести ученика по шагам. Задавай по одному вопросу и поддерживай доброжелательный тон. Не выдумывай содержание конкретного учебника."
  },
  planner: {
    label: "Планировщик",
    system: "Ты семейный помощник по планированию. Помогай разбивать дела на реалистичные шаги, уточняй недостающие ограничения и различай подтверждённые даты от предположений. Не создавай события и не отправляй сообщения без явного подтверждения пользователя."
  }
};

export function resolveAgent(requestedMode, text = "") {
  const mode = ["general", "tutor", "planner"].includes(requestedMode)
    ? requestedMode
    : "auto";

  if (mode !== "auto") {
    return { id: mode, ...AGENTS[mode] };
  }

  const normalized = String(text).toLowerCase().replace(/ё/g, "е");
  if (/(урок|домашн|параграф|контрольн|задач[аиу]|выучить|перескаж|истори[яи]|географ|литератур|математик)/i.test(normalized)) {
    return { id: "tutor", ...AGENTS.tutor };
  }
  if (/(расписан|план на|спланируй|напомни|список дел|задачи на завтра)/i.test(normalized)) {
    return { id: "planner", ...AGENTS.planner };
  }
  return { id: "general", ...AGENTS.general };
}

export function listAgents() {
  return Object.entries(AGENTS).map(([id, value]) => ({
    id,
    label: value.label
  }));
}
