# Контрольная точка: семейный помощник (2026-11-30)

## Текущая версия

- GitHub repository: `serpukhow/alice-ai-assistant`
- Рабочая ветка: `family-assistant-preview`
- База ветки: `main`
- Основной навык Алисы не менялся.
- Текущий AI в семейном приложении: Gemini primary → Cloudflare fallback.
- OpenAI Responses API adapter подготовлен, но выключен, ключ не требуется для текущего теста.
- Будущая модель по умолчанию в адаптере: `gpt-6-luna`; название и стандартные цены сверены с официальной документацией OpenAI.

## Последний успешный Preview-деплой

- Vercel project: `alice-ai-assistant-1c7l`
- Deployment ID: `dpl_6E8ZD1XpvqWwpsshk1y4zavhS6ZW`
- State: READY
- Branch: `family-assistant-preview`
- Commit: `9de565597e35b7a2fa4263ccd4bbcc6d547dba2e`
- Preview alias: https://alice-ai-assistant-1c7l-git-family-assistant-preview-serp6.vercel.app
- App route: https://alice-ai-assistant-1c7l-git-family-assistant-preview-serp6.vercel.app/family/

## Обновление 30.11.2026

- Пользователь успешно выполнил SQL-миграцию в Supabase: `Success. No rows returned`.
- Синтаксис двух SQL helper-функций исправлен в коммите `a45f41afbdceb214c0dd5174bac80aaa1cc69621`.
- Preview заново собран и получил статус READY после обновления документации.
- Следующий ручной шаг: добавить `SUPABASE_PUBLISHABLE_KEY` только в Preview для ветки `family-assistant-preview`, затем добавить Preview URL в Supabase Auth Redirect URLs.

## Проверено в Vercel

- `GET /family/` → HTTP 200.
- `GET /family/app.js` → HTTP 200.
- `GET /family/styles.css` → HTTP 200.
- `GET /family/manifest.webmanifest` → HTTP 200.
- `GET /api/family/config` → HTTP 200; сообщает Gemini primary / Cloudflare fallback.
- `POST /api/family/chat` без сессии → HTTP 503 с безопасным сообщением о недостающей настройке авторизации.
- `GET /api/family/memories` без сессии → HTTP 503.
- Vercel Preview build state: READY.

## Что уже находится в ветке

- `public/family/`: адаптивный интерфейс чата, регистрация/вход, PWA manifest, service worker, экран семьи и памяти.
- `api/family/config.js`: публичная конфигурация без секретов.
- `api/family/profile.js`: личный профиль, создание семьи и приглашения.
- `api/family/chat.js`: персональные разговоры, выбор агента, сохранение истории, автоматическое выделение фактов.
- `api/family/memories.js`: чтение/удаление личной памяти и модерация общих предложений.
- `lib/family/providers.js`: Gemini, Cloudflare и подготовленный OpenAI adapter.
- `lib/family/agents.js`: общий помощник, учебный режим, планировщик.
- `lib/family/supabase.js`: проверка Supabase Auth JWT и запросы с пользовательским токеном.
- `supabase/migrations/202611300001_family_assistant.sql`: новые изолированные таблицы, RPC и RLS.
- `FAMILY_ASSISTANT_SETUP.md`: инструкция по запуску и переходу на Luna.

## Обязательные ручные действия перед первым входом

1. **SQL-миграция выполнена пользователем успешно 30.11.2026.** Supabase вернул `Success. No rows returned`. Повторно запускать эту миграцию не нужно.
2. Добавить в Vercel project `alice-ai-assistant-1c7l` переменную `SUPABASE_PUBLISHABLE_KEY` со значением Publishable key (или legacy anon/public key) из Supabase. Environment: Preview; Git Branch: `family-assistant-preview`. В списке Preview-переменных этой переменной пока нет.
3. В Supabase Auth URL Configuration добавить redirect URL:
   `https://alice-ai-assistant-1c7l-git-family-assistant-preview-serp6.vercel.app/family/`
4. После этого снова проверить signup, login, создание семьи, приглашение второго аккаунта, разделение личных диалогов и память.

**Нельзя** вставлять `SUPABASE_SECRET_KEY`, service-role key или другие серверные секреты в браузерную конфигурацию.

## Безопасность и принятые правила

- Диалоги доступны только владельцу профиля.
- Личные воспоминания доступны только владельцу.
- Общие семейные факты доступны участникам семьи только после подтверждения владельцем.
- Личные данные не должны автоматически становиться семейными.
- Извлечение памяти запускается раз в 5 пользовательских реплик в одном диалоге.
- Факты о здоровье, политике, религии, финансах, контактах, точных адресах и секретах исключаются из автоматического сохранения.
- Supabase RLS используется как граница доступа; серверные ключи в браузер не передаются.
- Это тестовая закрытая бета; end-to-end шифрование не реализовано, администратор Supabase технически имеет доступ к базе.

## Будущий переход на GPT-6 Luna

Официальные сведения на дату контрольной точки:
- Model ID: `gpt-6-luna`.
- Standard: $0.10 / 1M input tokens, $0.50 / 1M output tokens.
- Responses API поддерживает текстовый ввод/вывод и function calling.
- Переход через Vercel Preview variables:
  - `OPENAI_API_KEY` (secret)
  - `OPENAI_MODEL=gpt-6-luna`
  - `OPENAI_REASONING_EFFORT=low`
  - `FAMILY_AI_PRIMARY=openai`
  - `FAMILY_AI_FALLBACK=gemini` (или `cloudflare`)
- После настройки переменных нужно выполнить новый Preview deploy и реальные тесты; production env и `main` не менять до отдельного решения.

## Следующая работа

1. Дождаться применения migration и настройки публичного ключа.
2. Проверить SQL/RLS и все API пути с двумя разными учётными записями.
3. Проверить браузерное поведение PWA на Android и ПК.
4. Улучшить список диалогов, управление пользователями и память на основании реального тестирования.
5. Только затем возвращаться к подключению действующего навыка Алисы.
