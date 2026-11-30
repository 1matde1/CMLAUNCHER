// Всё, что нужно поменять под свой сервер, лежит здесь.
module.exports = {
  serverName: 'CMLauncher',
  description:
    'Публичный ванильный СМП+ сервер майнкрафт с сюжетом, где есть свои кастомные штуки, добрая администрация и поддержка многих модов и плагинов. Здесь тебя ждёт продуманное выживание, честная игра, красивые локации и сообщество, готовое поддержать в любом приключении.',

  // Адрес сервера: "play.example.com" или "play.example.com:25565"
  serverAddress: '2.26.3.60:25573',
  minecraftVersion: '26.2',

  // null = брать последнюю стабильную версию Fabric Loader автоматически
  fabricLoaderVersion: null,

  // Необязательно: ссылка на mods-catalog.json на твоём сайте/GitHub.
  // Тогда моды можно добавлять и менять без обновления лаунчера.
  catalogUrl: '',
  updateUrl: '',

  vkUrl: 'https://t.me/ClassikMine',
  websiteUrl: 'https://shop.classikmine.ru/',

  defaultRamMb: 4096,

  // Базовые JVM-аргументы, которые всегда включены и не редактируются пользователем.
  baseJvmArgs: ['-XX:+UseG1GC', '-XX:MaxGCPauseMillis=100'],

  // Дополнительные JVM-аргументы по умолчанию (например, ['-Xmn1G']).
  defaultJvmArgs: [],
};
