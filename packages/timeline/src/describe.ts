import { z } from 'zod';
import type { Command } from './command.js';

/**
 * Что делает каждая команда и что значит каждый её аргумент. Нужно палитре команд и помощнику.
 * Время везде в тиках: 240 000 в секунде. Вложенные поля пишутся через точку: clips.speed.
 * Пропуск ловит тест: новая команда без описания не пройдёт.
 */
type About = { text: string; args?: Record<string, string> };

/** Аргументы, которые во всех командах значат одно и то же. */
const COMMON: Record<string, string> = {
  sequenceId: 'Секвенция, в которой правим.',
  ids: 'Клипы. Дорожки с замком пропускаются.',
  itemId: 'Клип.',
  trackId: 'Дорожка.',
  effectId: 'Эффект этого клипа.',
  maskId: 'Маска этого клипа.',
  at: 'Момент секвенции, тики.',
  delta: 'Сдвиг в тиках, округляется до кадра. Плюс вправо, минус влево.',
  duration: 'Длина, тики.',
  name: 'Название.',
  effects: 'Эффекты с параметрами, по порядку.',
  masks: 'Маски, на которые ссылаются эффекты.',
  strip: 'Полоса микшера: id звуковой дорожки, id субмикса или master.',
  busId: 'Субмикс.',
  transitionId: 'Переход.',
  gradeId: 'Версия цветокоррекции.',
  mediaRefId: 'Файл проекта.',
  assetId: 'Файл пространства.',
};

const LOOK: Record<string, string> = { 'style.style': 'Шрифт и цвет.', 'style.decor': 'Обводки и тени.', 'style.plate': 'Подложка.', 'style.align': 'Выравнивание.', 'style.leading': 'Межстрочный интервал.', 'style.width': 'Ширина, % кадра.', 'style.dock': 'Сверху, посередине или снизу.', 'style.margin': 'Отступ от края, %.', 'style.active': 'Слово, которое звучит сейчас: цвет, плашка, увеличение. null: выключить.', 'style.keywords': 'Цвет и жирность выделенных слов. null: выключить.', 'style.speakers': 'Цвет текста по имени говорящего.', 'style.rules': 'Правила читаемости: знаков в строке, строк, секунд на экране, знаков в секунду, пауза в кадрах.' };

const ABOUT: Record<string, About> = {
  // ---------- библиотека ----------
  'library.addMedia': { text: 'Добавляет в проект файл из пространства.', args: { id: 'id файла в проекте.', kind: 'Видео, звук или картинка. Пока файл не разобран, можно не указывать.', binId: 'Папка. Без неё файл ложится в корень.', hasAudio: 'Есть ли в файле звук.', take: 'Дубль записи голоса.', 'take.group': 'Записи одного места.', 'take.n': 'Номер дубля.', 'take.at': 'Где в секвенции писали, тики.', 'take.head': 'Сколько записано до этого места, тики.', voices: 'Имена говорящих по номеру.', matteOf: 'Файл, силуэт человека которого здесь лежит.', interpretation: 'Поправки к тому, как читать файл.', 'interpretation.fps': 'Частота кадров вместо записанной.', 'interpretation.colorSpace': 'Цветовая метка вместо записанной.' } },
  'library.createBin': { text: 'Создаёт папку в медиатеке.', args: { id: 'id новой папки.', parentId: 'Внутри какой папки, null: в корне.' } },
  'library.describeMedia': { text: 'Записывает длину, вид и наличие звука после разбора файла.', args: { id: 'Файл проекта.', kind: 'Видео, звук или картинка.', hasAudio: 'Есть ли звук.' } },
  'library.interpretMedia': { text: 'Меняет цветовую метку файла, если в нём она неверная или её нет.', args: { ids: 'Файлы проекта.', colorSpace: 'Метка, null: верить файлу.' } },
  'library.nameVoices': { text: 'Записывает, как зовут говорящих в файле.', args: { id: 'Файл проекта.', names: 'Имена по номеру голоса из расшифровки. Пустая строка: имени нет.' } },
  'library.moveBin': { text: 'Переносит папку в другую.', args: { id: 'Папка.', parentId: 'Куда, null: в корень.' } },
  'library.moveMedia': { text: 'Кладёт файлы в папку.', args: { ids: 'Файлы проекта.', binId: 'Папка, null: корень.' } },
  'library.relinkMedia': { text: 'Подставляет другой файл на место прежнего: клипы на таймлайне остаются.', args: { id: 'Файл проекта, который заменяем.', kind: 'Вид нового файла.', hasAudio: 'Есть ли в новом звук.' } },
  'library.removeBin': { text: 'Удаляет папку. Содержимое поднимается на уровень выше.', args: { id: 'Папка.' } },
  'library.removeMedia': { text: 'Убирает файлы из проекта. Файл, который стоит на таймлайне, убрать нельзя.', args: { ids: 'Файлы проекта.' } },
  'library.renameBin': { text: 'Переименовывает папку.', args: { id: 'Папка.' } },
  'library.renameMedia': { text: 'Переименовывает файл в проекте.', args: { id: 'Файл проекта.' } },
  // ---------- монтаж ----------
  'timeline.placeClips': { text: 'Ставит куски файлов на таймлайн. Клипы одного вызова связаны между собой: так ставят картинку вместе со звуком.', args: { clips: 'Что поставить.', 'clips.trackId': 'На какую дорожку.', 'clips.mediaRefId': 'Из какого файла.', 'clips.sourceIn': 'С какого места файла, тики.', 'clips.duration': 'Сколько на таймлайне, тики.', 'clips.audio': 'true: звук файла, false: картинка.', 'clips.speed': 'Скорость, 1 обычная.', mode: 'overwrite: поверх того, что есть. insert: раздвинуть.' } },
  'timeline.pasteItems': { text: 'Вставляет скопированные клипы.', args: { items: 'Клипы. Время в них считается от нуля.', mode: 'overwrite: поверх. insert: раздвинуть.' } },
  'timeline.removeRange': { text: 'Вырезает участок времени на дорожках.', args: { from: 'Начало, тики.', to: 'Конец, тики.', trackIds: 'На каких дорожках.', ripple: 'true: сдвинуть всё правее, false: оставить пустоту.' } },
  'timeline.removeRanges': { text: 'Вырезает много участков разом и смыкает края: паузы, лишние слова.', args: { ranges: 'Участки.', 'ranges.from': 'Начало, тики.', 'ranges.to': 'Конец, тики.', trackIds: 'Дорожки, которые режем кроме сдвигаемых вместе.', keep: 'Дорожки, которые остаются на месте, например музыка.' } },
  'timeline.moveRange': { text: 'Переставляет кусок монтажа на другое место: всё, что в нём стоит, едет вместе.', args: { from: 'Начало куска, тики.', to: 'Конец куска, тики.', at: 'Куда, в нынешнем времени, тики.', trackIds: 'Дорожки, которые двигаем кроме сдвигаемых вместе.', keep: 'Дорожки, которые остаются на месте, например музыка.' } },
  'timeline.removeItems': { text: 'Удаляет клипы.', args: { ripple: 'true: закрыть пробелы, false: оставить пустоту.' } },
  'timeline.closeGaps': { text: 'Закрывает пустые места на дорожке, сдвигая клипы влево.', args: { at: 'Момент внутри пробела. null: закрыть все пробелы дорожки.' } },
  'timeline.moveItems': { text: 'Двигает клипы по времени и между дорожками.', args: { lanes: 'На сколько дорожек сместить.', 'lanes.video': 'Видеодорожки, плюс вверх.', 'lanes.audio': 'Звуковые дорожки, плюс вниз.', 'lanes.caption': 'Дорожки субтитров.', mode: 'overwrite: поверх. insert: раздвинуть.', fine: 'Для звука: двигать до сэмпла, а не до кадра.' } },
  'timeline.swapItems': { text: 'Меняет клип местами с соседом.', args: { id: 'Клип.', direction: 'С левым или с правым соседом.' } },
  'timeline.trimItems': { text: 'Подрезает или вытягивает край клипа. Дальше исходника и соседа край не идёт.', args: { edge: 'start: начало, end: конец.', ripple: 'true: всё правее сдвигается вместе с краем.', fine: 'Для звука: до сэмпла, а не до кадра.' } },
  'timeline.rollEdit': { text: 'Двигает склейку между двумя клипами, общая длина прежняя.', args: { left: 'Клипы слева от склейки.', right: 'Клипы справа от склейки.' } },
  'timeline.slipItems': { text: 'Меняет содержимое клипа, его место и длина прежние.', args: { delta: 'На сколько сдвинуть материал, тики. Плюс: материал раньше.' } },
  'timeline.slideItems': { text: 'Двигает клип, соседи встык подстраивают свои края.' },
  'timeline.stretchItems': { text: 'Растягивает клип за край: материал тот же, меняется скорость.', args: { edge: 'Какой край тянем.' } },
  'timeline.setSpeed': { text: 'Задаёт скорость клипа.', args: { speed: '1 обычная, 2 вдвое быстрее, 0.5 вдвое медленнее.', ripple: 'true: сдвинуть всё правее под новую длину.' } },
  'timeline.splitItems': { text: 'Режет клипы в точке. Где точка вне клипа, он не меняется.' },
  'timeline.replaceClip': { text: 'Меняет материал клипа. Длина, эффекты и ключи остаются.', args: { sourceIn: 'С какого места нового файла, тики.' } },
  'timeline.linkItems': { text: 'Связывает клипы: дальше они двигаются вместе.' },
  'timeline.unlinkItems': { text: 'Разрывает связь клипов.' },
  'timeline.groupItems': { text: 'Собирает клипы в группу.' },
  'timeline.ungroupItems': { text: 'Разбивает группу.' },
  'timeline.enableItems': { text: 'Включает или выключает клипы. Выключенный стоит на месте, но не виден и не слышен.', args: { enabled: 'true: включить.' } },
  'timeline.setGain': { text: 'Задаёт громкость клипов.', args: { gain: 'Множитель: 1 без изменений, 0.5 тише на 6 дБ, 0 тишина.' } },
  // ---------- дорожки, маркеры, секвенции ----------
  'timeline.addTrack': { text: 'Добавляет дорожку.', args: { kind: 'Видео или звук.' } },
  'timeline.removeTrack': { text: 'Удаляет дорожку вместе с клипами.' },
  'timeline.updateTrack': { text: 'Меняет название и состояние дорожки.', args: { patch: 'Что поменять.', 'patch.name': 'Название.', 'patch.locked': 'Замок: дорожку нельзя править.', 'patch.syncLock': 'Сдвигать дорожку вместе с остальными при вставке.', 'patch.muted': 'Выключить звук или картинку.', 'patch.solo': 'Слышать только её.', 'patch.hidden': 'Спрятать картинку.' } },
  'timeline.putMarker': { text: 'Ставит маркер или меняет существующий с тем же id.', args: { marker: 'Маркер.', 'marker.id': 'id маркера.', 'marker.at': 'Место, тики.', 'marker.duration': 'Длина, 0: точка.', 'marker.name': 'Название.', 'marker.color': 'amber, red, green, blue или violet.', 'marker.kind': 'Заметка, задача, глава или удар музыки.', 'marker.note': 'Текст заметки.' } },
  'timeline.removeMarker': { text: 'Удаляет маркер.', args: { id: 'Маркер.' } },
  'project.addSequence': { text: 'Создаёт пустую секвенцию.', args: { id: 'id новой секвенции.', preset: 'Размер кадра под площадку.', frameRate: 'Кадров в секунду.' } },
  'project.insertSequence': { text: 'Вставляет готовую секвенцию: копию своей, из другого проекта или черновик. Все id внутри новые.', args: { id: 'id новой секвенции.', sequence: 'Секвенция целиком.', mediaRefs: 'Файлы, которых в этом проекте ещё нет.', analyses: 'Разборы стабилизации, на которые ссылаются клипы.', after: 'После какой секвенции поставить вкладку. Без неё: последней.' } },
  'project.renameSequence': { text: 'Переименовывает секвенцию.', args: { id: 'Секвенция.' } },
  'project.removeSequence': { text: 'Удаляет секвенцию. Последнюю и вложенную в другую удалить нельзя.', args: { id: 'Секвенция.' } },
  // ---------- микшер и умный звук ----------
  'timeline.setStrip': { text: 'Крутит ручку полосы микшера. Если у неё есть автоматизация, ставит ключ.', args: { param: 'gain: громкость, pan: панорама, depth: назад, center: в центр, lfe: в сабвуфер.', value: 'Значение: gain множитель, pan от −1 до 1, остальные от 0.' } },
  'timeline.writeStrip': { text: 'Записывает движение ручек микшера вместо прежнего на том же отрезке.', args: { writes: 'Записи.', 'writes.param': 'Какая ручка.', 'writes.from': 'Начало отрезка, тики.', 'writes.to': 'Конец отрезка, тики.', 'writes.keys': 'Точки: t время, v значение. Пусто: стереть.' } },
  'timeline.setAutomation': { text: 'Выбирает, как полоса пишет движения ручек во время игры.', args: { mode: 'read: не писать, write: всё, touch: пока держат, latch: с касания до остановки.' } },
  'timeline.setStripEffects': { text: 'Заменяет эффекты полосы микшера.' },
  'timeline.addBus': { text: 'Добавляет субмикс.' },
  'timeline.removeBus': { text: 'Удаляет субмикс. Кто в него играл, играет в мастер.' },
  'timeline.updateBus': { text: 'Переименовывает или выключает субмикс.', args: { muted: 'true: выключить.' } },
  'timeline.setRoute': { text: 'Направляет полосу в субмикс или мастер.', args: { out: 'Субмикс, null: мастер.' } },
  'timeline.setSend': { text: 'Отправляет часть звука полосы в субмикс.', args: { to: 'Субмикс.', gain: 'Сколько отправить, множитель. null: убрать посыл.', pre: 'true: до ручки громкости.' } },
  'timeline.setLayout': { text: 'Переключает секвенцию между стерео и 5.1.', args: { layout: 'stereo или 5.1.' } },
  'timeline.setRole': { text: 'Говорит, что это за звук: речь, музыка, эффект или фон.', args: { role: 'Тип, null: не указан.' } },
  'timeline.setRoleKnob': { text: 'Крутит параметр звукового эффекта на клипах. Нет эффекта, значит ставит его.', args: { type: 'Звуковой эффект.', param: 'Его параметр.', value: 'Значение.' } },
  'timeline.duck': { text: 'Приглушает клипы ключами громкости там, где говорят.', args: { speech: 'Где говорят.', 'speech.from': 'Начало, тики секвенции.', 'speech.to': 'Конец, тики секвенции.', depth: 'На сколько дБ тише.', attack: 'За сколько тиков уходить вниз.', release: 'За сколько тиков возвращаться.' } },
  'timeline.setBeats': { text: 'Ставит маркеры на удары музыки вместо прежних на этом отрезке.', args: { from: 'Начало отрезка, тики.', to: 'Конец отрезка, тики.', at: 'Удары, тики.' } },
  'timeline.layOnBeats': { text: 'Раскладывает видеоклипы подряд: каждый от одного удара до следующего.', args: { beats: 'Удары, тики. Клипов встанет на один меньше.' } },
  // ---------- свойства, эффекты, маски ----------
  'timeline.setProperty': { text: 'Меняет значение свойства. Если у него есть ключи, ставит ключ в точке at.', args: { path: 'Где лежит значение: ["motion","x"], ["opacity"], ["effects", id, "params", "radius"], ["audio","gain"].', value: 'Новое значение.' } },
  'timeline.setMany': { text: 'Меняет несколько значений одним шагом.', args: { values: 'Пары путь и значение.', 'values.path': 'Где лежит значение.', 'values.value': 'Новое значение.' } },
  'timeline.setKeys': { text: 'Заменяет все ключи значения. Пустой список убирает анимацию.', args: { path: 'Где лежит значение.', keys: 'Ключи. Время t от начала клипа.', 'keys.t': 'Время от начала клипа, тики.', 'keys.v': 'Значение.', 'keys.interp': 'Ход к следующему ключу: ровно, скачком или по кривой.', 'keys.in': 'Ручка кривой на входе.', 'keys.out': 'Ручка кривой на выходе.', value: 'Значение, если ключей нет.' } },
  'timeline.editKeys': { text: 'Меняет ключи нескольких значений клипа одним шагом.', args: { edits: 'Правки.', 'edits.path': 'Где лежит значение.', 'edits.keys': 'Новые ключи.', 'edits.value': 'Значение, если ключей нет.' } },
  'timeline.setLook': { text: 'Меняет режим наложения и то, как клип вписан в кадр.', args: { blend: 'Режим наложения.', fit: 'fit: вписать, fill: заполнить, stretch: растянуть.', scale: 'Масштаб по обеим осям, 1 без изменений.' } },
  'timeline.resetMotion': { text: 'Возвращает движение, масштаб и кадрирование к начальным.' },
  'timeline.addEffect': { text: 'Добавляет эффект со значениями по умолчанию. Звуковой ложится на звук, остальные на картинку.', args: { type: 'Какой эффект.' } },
  'timeline.removeEffect': { text: 'Убирает эффект с клипа.' },
  'timeline.moveEffect': { text: 'Меняет порядок эффектов.', args: { to: 'Новое место в списке, с нуля.' } },
  'timeline.enableEffect': { text: 'Включает или выключает эффект.', args: { enabled: 'true: включить.' } },
  'timeline.pasteEffects': { text: 'Добавляет на клипы готовый набор эффектов.' },
  'timeline.pasteAttributes': { text: 'Переносит свойства одного клипа на другие.', args: { from: 'Клип-образец целиком.', what: 'Что перенести.' } },
  'timeline.addMask': { text: 'Добавляет маску на клип или на один эффект.', args: { effectId: 'Эффект, null: весь клип.', kind: 'Прямоугольник, эллипс, градиент или контур пером.', nodes: 'Точки контура в долях клипа, для пера.', 'nodes.x': 'По горизонтали, от 0 до 1.', 'nodes.y': 'По вертикали, от 0 до 1.', 'nodes.in': 'Ручка на входе.', 'nodes.out': 'Ручка на выходе.' } },
  'timeline.removeMask': { text: 'Удаляет маску.' },
  'timeline.updateMask': { text: 'Меняет режим маски.', args: { inverted: 'true: наоборот, всё кроме неё.', mode: 'Сложить, вычесть или пересечь с теми, что выше.' } },
  'timeline.moveMask': { text: 'Меняет порядок масок.', args: { before: 'Перед какой маской поставить, null: в конец.' } },
  'timeline.setMaskTrack': { text: 'Привязывает маску к найденному пути объекта.', args: { track: 'Путь, null: маска стоит на месте.', 'track.mode': 'Только место, с масштабом и поворотом или с перспективой.', 'track.box': 'Рамка маски в начале пути.', 'track.quad': 'Углы рамки по времени.' } },
  'timeline.correctMask': { text: 'Правит маску, которая едет за объектом, начиная с этого кадра.', args: { values: 'Новые значения маски по именам.' } },
  'timeline.putTracker': { text: 'Сохраняет найденный путь точек.', args: { tracker: 'Точки.', 'tracker.id': 'id.', 'tracker.name': 'Название.', 'tracker.points': 'Места точек по времени.' } },
  'timeline.removeTracker': { text: 'Удаляет путь точек.', args: { trackerId: 'Какой.' } },
  'timeline.pinCorners': { text: 'Натягивает картинку на четыре точки.', args: { corners: 'Углы по времени.' } },
  'timeline.setMatte': { text: 'Режет клип по форме того, что лежит на другой дорожке.', args: { matte: 'Форма, null: убрать.', 'matte.trackId': 'Дорожка-форма.', 'matte.by': 'По прозрачности или по яркости.', 'matte.inverted': 'true: наоборот.' } },
  'timeline.setStabilize': { text: 'Стабилизирует клип по готовому разбору движения камеры.', args: { stabilize: 'Настройки, null: выключить.', 'stabilize.analysis': 'Разбор.', 'stabilize.mode': 'Плавно или как со штатива.', 'stabilize.strength': 'Плавность.', 'stabilize.crop': 'Предел приближения.', 'stabilize.edges': 'Прятать края или показывать.', 'stabilize.rolling': 'Насколько выпрямить «желе».', analysis: 'Новый разбор, если его только что посчитали.', 'analysis.id': 'id разбора.', 'analysis.mediaRefId': 'Файл.', 'analysis.from': 'Начало, секунды.', 'analysis.step': 'Шаг, секунды.', 'analysis.aspect': 'Ширина к высоте.', 'analysis.data': 'Движение по кадрам.' } },
  'timeline.addAdjustment': { text: 'Добавляет слой коррекции: его эффекты действуют на всё, что ниже.' },
  // ---------- звук и время ----------
  'timeline.setSound': { text: 'Меняет каналы и высоту звука.', args: { channels: 'Как есть, моно, один из каналов или местами.', pitch: 'Высота в полутонах, от −24 до 24.' } },
  'timeline.setFade': { text: 'Делает нарастание или затухание звука на краю клипа.', args: { edge: 'in: в начале, out: в конце.', shape: 'Форма кривой.' } },
  'timeline.scaleGains': { text: 'Умножает громкость клипов, каждому своё число. Линия громкости сохраняет форму.', args: { items: 'Клипы.', 'items.id': 'Клип.', 'items.by': 'Во сколько раз громче.' } },
  'timeline.setTime': { text: 'Меняет направление, сохранение высоты голоса и промежуточные кадры.', args: { reverse: 'true: задом наперёд.', keepPitch: 'true: голос не меняет высоту при другой скорости.', interpolation: 'Повтор кадра, смесь соседних или дорисовка.' } },
  'timeline.setSpeedCurve': { text: 'Задаёт скорость кривой по времени клипа.', args: { keys: 'Точки. Пусто: ровная скорость.', 'keys.t': 'Время от начала клипа, тики.', 'keys.v': 'Скорость.', 'keys.interp': 'Ход к следующей точке.', 'keys.in': 'Ручка на входе.', 'keys.out': 'Ручка на выходе.' } },
  'timeline.applySpeedPreset': { text: 'Применяет готовый разгон, растянутый на длину клипа.', args: { preset: 'Какой разгон.' } },
  'timeline.freezeFrame': { text: 'Останавливает кадр.', args: { duration: 'Вставить стоп-кадр этой длины. null: клип замирает целиком.' } },
  // ---------- титры и субтитры ----------
  'timeline.addGraphic': { text: 'Ставит титр или фигуру на видеодорожку. Нужно одно из двух: text или shape.', args: { text: 'Титр.', 'text.content': 'Слова.', 'text.styleId': 'Общий стиль.', 'text.style': 'Шрифт, размер, цвет.', 'text.runs': 'Куски со своим стилем.', 'text.align': 'Выравнивание.', 'text.leading': 'Межстрочный интервал.', 'text.gap': 'Отступ между абзацами.', 'text.width': 'Ширина блока в % кадра, null: по тексту.', shape: 'Фигура.', 'shape.kind': 'Вид.', 'shape.width': 'Ширина, % высоты кадра.', 'shape.height': 'Высота, % высоты кадра.', 'shape.radius': 'Скругление.', 'shape.sides': 'Сколько сторон или лучей.', 'shape.inner': 'Внутренний радиус звезды.', 'shape.nodes': 'Точки контура.', 'shape.closed': 'Замкнут ли контур.', 'shape.fill': 'Заливка, null: без неё.', 'shape.line': 'Линия, null: без неё.', 'shape.head': 'Наконечники стрелки.', graphic: 'Оформление и анимация.', 'graphic.decor': 'Обводки и тени.', 'graphic.plate': 'Подложка.', 'graphic.knockout': 'Вырезать буквы из подложки.', 'graphic.anim': 'Появление, жизнь и уход.', x: 'Середина по горизонтали, доля кадра.', y: 'Середина по вертикали, доля кадра.' } },
  'timeline.editText': { text: 'Меняет слова, стиль и раскладку титра.', args: { content: 'Новые слова.', style: 'Что поменять в стиле.', 'style.font': 'Шрифт.', 'style.weight': 'Жирность, 100–900.', 'style.italic': 'Курсив.', 'style.axes': 'Оси вариативного шрифта.', 'style.size': 'Размер, % высоты кадра.', 'style.tracking': 'Разрядка.', 'style.case': 'Регистр.', 'style.kerning': 'Кернинг.', 'style.ligatures': 'Лигатуры.', 'style.fill': 'Цвет или градиент.', 'style.underline': 'Подчёркивание.', range: 'Для каких знаков стиль. Без него: для всех.', 'range.from': 'С какого знака.', 'range.to': 'До какого.', block: 'Раскладка блока.', 'block.align': 'Выравнивание.', 'block.leading': 'Межстрочный интервал.', 'block.gap': 'Отступ между абзацами.', 'block.width': 'Ширина, null: по тексту.' } },
  'timeline.editShape': { text: 'Меняет фигуру.', args: { patch: 'Что поменять.', 'patch.width': 'Ширина.', 'patch.height': 'Высота.', 'patch.radius': 'Скругление.', 'patch.sides': 'Сколько сторон.', 'patch.inner': 'Внутренний радиус звезды.', 'patch.nodes': 'Точки контура.', 'patch.closed': 'Замкнут ли контур.', 'patch.fill': 'Заливка.', 'patch.line': 'Линия.', 'patch.head': 'Наконечники.' } },
  'timeline.editGraphic': { text: 'Меняет обводки, подложку и анимацию титра.', args: { patch: 'Оформление.', 'patch.decor': 'Обводки и тени.', 'patch.plate': 'Подложка, null: убрать.', 'patch.knockout': 'Вырезать буквы из подложки.', anim: 'Анимация. null убирает её часть.', 'anim.in': 'Появление.', 'anim.out': 'Уход.', 'anim.loop': 'Пока на экране.' } },
  'timeline.addCaptionTrack': { text: 'Создаёт дорожку субтитров с готовыми репликами.', args: { language: 'Язык: ru, ky, en или другой код.', cues: 'Реплики.', 'cues.start': 'Начало, тики.', 'cues.end': 'Конец, тики.', 'cues.text': 'Слова.', 'cues.speaker': 'Кто говорит.', 'cues.words': 'Время каждого слова от начала реплики.', 'cues.keys': 'Номера выделенных слов.', style: 'Вид, если он не такой, как у других дорожек.', ...LOOK } },
  'timeline.setCaptionTrack': { text: 'Меняет язык и вид субтитров дорожки.', args: { language: 'Язык.', style: 'Вид.', ...LOOK, all: 'true: для всех дорожек субтитров.' } },
  'timeline.addCaption': { text: 'Добавляет реплику.', args: { content: 'Слова.' } },
  'timeline.editCaption': { text: 'Меняет слова реплики, выделение и кто говорит.', args: { content: 'Слова.', speaker: 'Кто говорит, null: не указан.', keys: 'Номера выделенных слов.' } },
  'timeline.splitCaption': { text: 'Делит реплику на две.', args: { char: 'После какого знака делить.', at: 'Когда начинается вторая, тики. Без него: по доле знаков.' } },
  'timeline.mergeCaptions': { text: 'Склеивает соседние реплики в одну.' },
  // ---------- кадр и склейки ----------
  'timeline.reframe': { text: 'Меняет размер кадра и ведёт в нём лицо или середину картинки.', args: { width: 'Ширина, точки.', height: 'Высота, точки.', subjects: 'За кем идти в каждом клипе.', 'subjects.itemId': 'Клип.', 'subjects.aspect': 'Ширина картинки файла, делённая на высоту.', 'subjects.keys': 'Путь: время от начала клипа и середина в долях картинки.' } },
  'timeline.splitAt': { text: 'Режет клипы сразу в нескольких местах.', args: { at: 'Моменты секвенции, тики.' } },
  // ---------- переходы ----------
  'timeline.addTransition': { text: 'Ставит переход на склейки.', args: { cuts: 'Склейки.', 'cuts.trackId': 'Дорожка.', 'cuts.fromItemId': 'Клип слева. Без него: из пустоты.', 'cuts.toItemId': 'Клип справа. Без него: в пустоту.', type: 'Какой переход.', align: 'По центру склейки, от неё или до неё.', missing: 'Если материала за краем мало: повторить кадр или укоротить клип.' } },
  'timeline.updateTransition': { text: 'Меняет вид, место и длину перехода.', args: { type: 'Другой переход.', align: 'По центру склейки, от неё или до неё.', start: 'Начало, тики.' } },
  'timeline.setTransitionParam': { text: 'Меняет настройку перехода.', args: { name: 'Настройка.', value: 'Значение.' } },
  'timeline.removeTransitions': { text: 'Убирает переходы.', args: { transitionIds: 'Какие.' } },
  // ---------- цветокоррекция ----------
  'timeline.addGrade': { text: 'Добавляет клипу ещё одну версию цветокоррекции и включает её.', args: { name: 'Название новой версии.', first: 'Как назвать прежнюю, если версий ещё не было.' } },
  'timeline.useGrade': { text: 'Переключает клип на другую версию цветокоррекции.' },
  'timeline.removeGrade': { text: 'Удаляет версию цветокоррекции. Включённую удалить нельзя.' },
  'timeline.applyGrade': { text: 'Ставит клипам готовую цветокоррекцию вместо прежней.' },
  'project.addStill': { text: 'Сохраняет кадр с цветокоррекцией в галерею проекта.', args: { thumb: 'Маленькая картинка, data URL.' } },
  'project.renameStill': { text: 'Переименовывает кадр галереи.', args: { id: 'Кадр.' } },
  'project.removeStill': { text: 'Удаляет кадр из галереи.', args: { id: 'Кадр.' } },
};

export const describeOf = (id: string): string => ABOUT[id]?.text ?? '';
/** Описание аргумента. path: clips.speed. */
export const describeArg = (id: string, path: string): string | undefined => ABOUT[id]?.args?.[path] ?? (path.includes('.') ? undefined : COMMON[path]);

type Json = { type?: string; properties?: Record<string, Json>; items?: Json; anyOf?: Json[]; description?: string } & Record<string, unknown>;
/** Поля, у которых описания лежат на один уровень глубже. Крупные части документа описаны одним словом. */
const inner = (s: Json): Record<string, Json> => s.properties ?? s.items?.properties ?? s.anyOf?.map(inner).find((x) => Object.keys(x).length) ?? {};
const PART = new Set(['effects', 'masks', 'items', 'from', 'sequence', 'mediaRefs', 'analyses']);

/** Схема аргументов вместе с описаниями: для палитры, подсказок и помощника. */
export function schemaOf(c: Command): Json {
  const s = z.toJSONSchema(c.args, { io: 'input', unrepresentable: 'any' }) as Json;
  for (const { path, field } of fieldsOf(c.id, s)) { const text = describeArg(c.id, path); if (text) field.description = text; }
  return s;
}
/** Все поля, у которых обязано быть описание. */
export function fieldsOf(id: string, s: Json): { path: string; field: Json }[] {
  return Object.entries(s.properties ?? {}).flatMap(([k, field]) => [
    { path: k, field },
    ...(PART.has(k) && !Object.keys(ABOUT[id]?.args ?? {}).some((a) => a.startsWith(`${k}.`)) ? [] : Object.entries(inner(field)).map(([q, f]) => ({ path: `${k}.${q}`, field: f }))),
  ]);
}
