'use strict';

window.agroWeb = {
  storagePrefix: window.parent.agroTrainingPrefix || 'standalone/',
  checkLesson: window.parent.agroCheckLesson || (() => { throw new Error('Открой обучение из кабинета разметчика.'); }),
  finishCourse: window.parent.agroFinishCourse,
};
