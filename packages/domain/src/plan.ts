// План статьи — одна сумма в месяц для всех месяцев, прошлых и будущих

// План на год — двенадцать таких, до рубля: год, деленный на 12
// с копейками, складывается обратно в ту же сумму
export const yearPlan = (monthly: number): number => Math.round((monthly * 12) / 100) * 100;

// Сумма на год поровну по месяцам
export const monthOfYear = (yearly: number): number => Math.round(yearly / 12);
