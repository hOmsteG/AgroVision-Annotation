'use strict';

window.agroWeb = {
  browserDownload: true,
  storagePrefix: window.parent.agroTrainingPrefix || 'standalone/',
  checkLesson: window.parent.agroCheckLesson || (() => { throw new Error('Открой обучение из кабинета разметчика.'); }),
};
