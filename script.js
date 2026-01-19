// ==== 設定 ====
const RANGES = [
    { id: 'S', max: 50.0, class: 'status-s', voice: 'Sサイズ' },
    { id: 'M', max: 70.0, class: 'status-m', voice: 'Mサイズ' },
    { id: 'L', max: 999.0, class: 'status-l', voice: 'Lサイズ' }
];

// 【重要】UUIDをすべて小文字の正式な文字列定数にする（エラー2対策）
const RENPHO_SERVICE_UUID = "0000fff0-0000-1000-8000-00805f9b34fb";
const RENPHO_CHAR_UUID    = "0000fff1-0000-1000-8000-00805f9b34fb";
const STANDARD_SERVICE_UUID = "0000181d-0000-1000-8000-00805f9b34fb"; // 標準規格

const connectBtn = document.getElementById('connectBtn');
const weightDisplay = document.getElementById('weightDisplay');
const rankDisplay = document.getElementById('rankDisplay');
const app = document.getElementById('app');
const rawValSpan = document.getElementById('rawVal');
const statusLog = document.getElementById('statusLog');
const calcModeSelect = document.getElementById('calcMode');

let bluetoothDevice;
let lastWeight = 0;
let stableCount = 0;

function log(msg) {
    const time = new Date().toLocaleTimeString();
    statusLog.innerText = `[${time}] ${msg}\n` + statusLog.innerText;
    console.log(msg);
}

// ページ読み込み時のチェック
window.onload = function() {
    log("準備完了: ボタンを押してください");
    if (!navigator.bluetooth) {
        log("⚠️エラー: Bluetooth機能が見つかりません");
    }
};

connectBtn.addEventListener('click', async () => {
    try {
        log("接続プロセス開始...");
        
        // iOS対策: 無音再生で音声機能を起こす
        const uttr = new SpeechSynthesisUtterance("接続");
        window.speechSynthesis.speak(uttr);

        // --- 検索設定の修正（ここが重要） ---
        // エラー2を回避するため、複雑なフィルターをやめ、
        // 「名前の部分一致」か「サービスID」でシンプルに探す
        
        const options = {
            filters: [
                { namePrefix: "ES" },      // RENPHOによくある名前
                { namePrefix: "Renpho" },  // そのままの名前
                { namePrefix: "Scale" },   // 一般的な名前
                { services: [RENPHO_SERVICE_UUID] },   // サービスID指定
                { services: [STANDARD_SERVICE_UUID] }
            ],
            // ここで使うサービスを全て明記しないとアクセス拒否される
            optionalServices: [
                RENPHO_SERVICE_UUID, 
                STANDARD_SERVICE_UUID,
                "0000fff0-0000-1000-8000-00805f9b34fb", // 念のため重複記載
                "0000181b-0000-1000-8000-00805f9b34fb"  // 体組成計規格
            ]
        };

        log("デバイス検索パネルを開きます...");
        bluetoothDevice = await navigator.bluetooth.requestDevice(options);

        log(`選択されました: ${bluetoothDevice.name}`);
        log("サーバーに接続中...");
        
        const server = await bluetoothDevice.gatt.connect();
        log("接続成功！サービスを取得します...");

        const services = await server.getPrimaryServices();
        log(`${services.length}個のサービスを発見`);

        let targetChar = null;

        // RENPHOのサービス(FFF0)を優先的に探す
        for (const service of services) {
            log(`確認: ${service.uuid}`);
            
            try {
                const chars = await service.getCharacteristics();
                for (const char of chars) {
                    // Notifyプロパティを持つものを探す
                    if (char.properties.notify || char.properties.indicate) {
                        log(`★データ送信元を発見: ${char.uuid}`);
                        targetChar = char;
                        
                        // RENPHOの本命(FFF1)なら即決
                        if (char.uuid.includes("fff1")) break;
                    }
                }
            } catch (e) {
                log(`・スキップ: ${service.uuid}`);
            }
            
            if (targetChar && targetChar.uuid.includes("fff1")) break;
        }

        if (!targetChar) {
            throw new Error("データを受信できる場所が見つかりませんでした");
        }

        log("通知をオンにします...");
        await targetChar.startNotifications();
        targetChar.addEventListener('characteristicvaluechanged', handleData);
        
        log("受信開始！体重計に乗ってください");
        connectBtn.textContent = "接続済み";
        connectBtn.style.backgroundColor = "#34C759";

    } catch (error) {
        // エラー詳細を表示
        log(`✕エラー発生: ${error.name} (${error.code || '-'})`);
        log(`詳細: ${error.message}`);
        alert(`接続失敗:\n${error.message}`);
    }
});

function handleData(event) {
    const value = event.target.value;
    const data = new Uint8Array(value.buffer);
    
    // RENPHOデータの解析 (Header + High + Low ...)
    // 多くのモデルは Index 2と3 に重量データ
    let rawVal = 0;
    
    if (data.length >= 4) {
        // [Header, Flag, High, Low, Checksum]
        rawVal = (data[2] << 8) + data[3];
    } else if (data.length >= 2) {
        // [High, Low]
        rawVal = (data[0] << 8) + data[1];
    }

    rawValSpan.innerText = rawVal;

    const mode = calcModeSelect.value;
    // デフォルトは ÷20 (0.05kg単位)
    let weight = rawVal / (mode === 'div20' ? 20 : 100);

    updateUI(weight);
}

function updateUI(weight) {
    // フィルター: 異常値は無視
    if (weight > 300 || weight <= 0.5) return;

    weightDisplay.innerText = weight.toFixed(2);

    // 安定判定
    if (Math.abs(lastWeight - weight) < 0.05) {
        stableCount++;
    } else {
        stableCount = 0;
        resetRank();
    }
    lastWeight = weight;

    // 安定したらランク判定
    if (stableCount > 8) { 
        determineRank(weight);
    }
}

function determineRank(weight) {
    const lastSpoken = parseFloat(app.getAttribute('data-last-spoken') || 0);
    if (Math.abs(lastSpoken - weight) < 0.1) return;

    let currentRank = null;
    for (const range of RANGES) {
        if (weight < range.max) {
            currentRank = range;
            break;
        }
    }

    if (currentRank) {
        app.className = currentRank.class;
        rankDisplay.innerText = currentRank.id;

        const intPart = Math.floor(weight);
        const decPart = Math.round((weight % 1) * 10);
        let text = `${currentRank.voice}、${intPart}キロ`;
        if (decPart > 0) text += `${decPart}`;
        
        speak(text);
        app.setAttribute('data-last-spoken', weight.toFixed(2));
    }
}

function resetRank() {
    if(app.className !== 'status-waiting') {
        app.className = 'status-waiting';
        rankDisplay.innerText = '--';
    }
}

function speak(text) {
    if (window.speechSynthesis.speaking) return;
    const uttr = new SpeechSynthesisUtterance(text);
    uttr.lang = "ja-JP";
    window.speechSynthesis.speak(uttr);
}