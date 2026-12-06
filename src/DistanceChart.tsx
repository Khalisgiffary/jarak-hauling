import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

type Props = { data: { name: string; distance: number }[] };

export default function DistanceChart({ data }: Props) {
  return (
    <div className="recharts-wrap">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 16, right: 12, bottom: 2, left: -18 }}>
          <CartesianGrid stroke="#edf0f4" strokeDasharray="3 4" vertical={false} />
          <XAxis dataKey="name" tick={{ fontSize: 9, fill: "#8190a1" }} axisLine={{ stroke: "#dfe4ea" }} tickLine={false} />
          <YAxis tick={{ fontSize: 8, fill: "#8995a3" }} axisLine={false} tickLine={false} />
          <Tooltip
            formatter={(value) => [`${Number(value).toFixed(2)} km`, "Distance"]}
            contentStyle={{ borderRadius: 6, border: "1px solid #e5e9ef", fontSize: 10 }}
          />
          <Bar dataKey="distance" name="Distance" fill="#3977e5" radius={[4, 4, 0, 0]} maxBarSize={44} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
