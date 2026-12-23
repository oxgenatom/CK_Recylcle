export default function ReceiptListDate({
  date,
  createdAt,
}: {
  date: string;
  createdAt?: string;
}) {
  const recordedAt = createdAt ? new Date(createdAt) : null;
  const valid = recordedAt && Number.isFinite(recordedAt.getTime());
  return (
    <small className="receipt-date">
      <span>{date}</span>
      {valid && (
        <time
          className="receipt-recorded-time"
          dateTime={recordedAt.toISOString()}
          title={`บันทึกเมื่อ ${recordedAt.toLocaleString("th-TH", { timeZone: "Asia/Bangkok" })} (เวลาไทย)`}
        >
          บันทึก {recordedAt.toLocaleTimeString("en-GB", {
            timeZone: "Asia/Bangkok",
            hour: "2-digit",
            minute: "2-digit",
            second: "2-digit",
            hourCycle: "h23",
          })} น.
        </time>
      )}
    </small>
  );
}
