const string = { type: "string" };
const strings = { type: "array", items: string };
const object = (properties, required = []) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});
const scope = { type: "string", enum: ["memory", "chat"] };

/** @type {Array<[string, string, Record<string, unknown>]>} */
const definitions = [
  [
    "find_schema",
    "Найти опубликованные документы, справочники и регистры по части технического имени. Например ЗаказПокупателя или Контрагенты.",
    object({ term: string }, ["term"]),
  ],
  [
    "describe_entity",
    "Получить точные поля и ключи опубликованной сущности, подсказку из выгрузки Конфигуратора.",
    object({ entity: string }, ["entity"]),
  ],
  [
    "company_rules",
    "Найти определения и обязательные отборы компании. Пустая строка даёт оглавление.",
    object({ term: string }, ["term"]),
  ],
  [
    "read_rows",
    "Прочитать строки 1С. Выбирай только нужные поля. При уточнении перечитай источник. Для последних заказов sort=Date, descending=true. Для короткого номера используй endswith. Даты в формате YYYY-MM-DD. Для валюты по ВалютаДокумента_Key прочитай Catalog_Валюты и Description. Продолжение страницы через skip.",
    object(
      {
        entity: string,
        fields: strings,
        filters: {
          type: "array",
          items: object(
            {
              field: string,
              op: {
                type: "string",
                enum: ["eq", "ne", "ge", "gt", "le", "lt", "contains", "startswith", "endswith"],
              },
              value: string,
            },
            ["field", "op", "value"],
          ),
        },
        sort: string,
        descending: { type: "boolean" },
        take: { type: "integer", minimum: 1, maximum: 50 },
        skip: { type: "integer", minimum: 0 },
      },
      ["entity", "fields"],
    ),
  ],
  [
    "stock_balance",
    "Получить остаток по опубликованному правилу компании из виртуальной таблицы Balance на указанную дату. При нескольких правилах передай id выбранного в rule.",
    object({ date: string, itemKey: string, rule: string }, ["date"]),
  ],
  [
    "summarize",
    "Подсчитать число записей или сумму числового поля полной выборки. Для сумм документов выбери валюту вместе с суммой. Подсчёт выполняется сервером.",
    object({ result: string, field: string }, ["result"]),
  ],
  [
    "list_files",
    "Показать имена текстовых файлов сотрудника. memory между диалогами, chat только в этом диалоге. Версия доступна при чтении.",
    object({ scope }, ["scope"]),
  ],
  [
    "read_file",
    "Прочитать текстовый файл и его версию из личной области.",
    object({ scope, name: string }, ["scope", "name"]),
  ],
  [
    "write_file",
    "Создать или обновить личную заметку по явной просьбе пользователя. При обновлении передай version из read_file.",
    object({ scope, name: string, text: string, version: string }, ["scope", "name", "text"]),
  ],
  [
    "delete_file",
    "Удалить указанную личную заметку по явной просьбе сотрудника. Передай текущую version.",
    object({ scope, name: string, version: string }, ["scope", "name", "version"]),
  ],
  [
    "present",
    "Завершить ответ. Для фактов используй [[r1.1.Поле]]: идентификатор результата, номер строки с 1, точное имя поля. Числа и имена бери из результатов. Для таблицы передай table с id, сервер подставит строки. Пустой результат не означает, что объекта вообще нет.",
    object(
      {
        outcome: { type: "string", enum: ["answer", "clarification", "insufficient_data"] },
        text: string,
        table: string,
      },
      ["outcome", "text"],
    ),
  ],
];
export const specs = definitions.map(([name, description, parameters]) => ({
  name,
  description,
  parameters,
}));
