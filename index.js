require('dotenv').config();
const { Client, GatewayIntentBits, Partials, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const sqlite3 = require('sqlite3').verbose();
const cron = require('node-cron');
const PDFDocument = require('pdfkit');
const fs = require('fs');
const { AttachmentBuilder } = require('discord.js');
const express = require('express');
const app = express();
app.set('view engine', 'ejs');

// 1. Database Setup
const db = new sqlite3.Database('./attendance.db');
db.serialize(() => {
    db.run(`CREATE TABLE IF NOT EXISTS daily_stats (
        userId TEXT, 
        date TEXT, 
        presenceSeconds INTEGER DEFAULT 0, 
        voiceSeconds INTEGER DEFAULT 0,
        workSeconds INTEGER DEFAULT 0,
        lastPresenceTimestamp INTEGER, 
        lastVoiceTimestamp INTEGER, 
        lastWorkTimestamp INTEGER,      
        PRIMARY KEY (userId, date)
    )`);

    db.run(`CREATE TABLE IF NOT EXISTS daily_stats (
        userId TEXT, date TEXT, presenceSeconds INTEGER DEFAULT 0, voiceSeconds INTEGER DEFAULT 0,
        lastPresenceTimestamp INTEGER, lastVoiceTimestamp INTEGER, PRIMARY KEY (userId, date)
    )`);

    
    
    // NEW: Table for tasks
    db.run(`CREATE TABLE IF NOT EXISTS tasks (
        id INTEGER PRIMARY KEY AUTOINCREMENT, userId TEXT, task TEXT, status TEXT DEFAULT 'Pending'
    )`);
});

// Global variables to track the active meeting
let currentMeeting = null; 
let meetingInterval = null;

// Helper function to get today's date in YYYY-MM-DD format
const getToday = () => new Date().toISOString().split('T')[0];

// 2. Discord Client Setup
const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.GuildPresences,
        GatewayIntentBits.GuildVoiceStates,
        GatewayIntentBits.GuildMembers
    ],
    partials: [Partials.User, Partials.GuildMember]
});


// Helper to ensure user exists in DB for the day
async function ensureUser(userId) {
    const today = getToday();
    return new Promise((resolve) => {
        db.get(`SELECT * FROM daily_stats WHERE userId = ? AND date = ?`, [userId, today], (err, row) => {
            if (!row) {
                db.run(`INSERT INTO daily_stats (userId, date) VALUES (?, ?)`, [userId, today], () => resolve());
            } else {
                resolve(row);
            }
        });
    });
}

// Track when someone is typing
client.on('typingStart', async (typing) => {
    if (typing.user.bot) return;
    await trackWorkActivity(typing.user.id);
});

// Track when someone sends a message
client.on('messageCreate', async (message) => {
    if (message.author.bot) return;
    await trackWorkActivity(message.author.id);
});

async function trackWorkActivity(userId) {
    const today = getToday();
    const now = Date.now();
    
    db.get(`SELECT lastWorkTimestamp FROM daily_stats WHERE userId = ? AND date = ?`, [userId, today], (err, row) => {
        if (!row) return;

        // If they haven't worked in the last 10 minutes, start a new "Active Session"
        if (!row.lastWorkTimestamp || (now - row.lastWorkTimestamp) > 10 * 60 * 1000) {
            db.run(`UPDATE daily_stats SET lastWorkTimestamp = ? WHERE userId = ? AND date = ?`, [now, userId, today]);
        } else {
            // If they are still active, calculate the gap and add it to workSeconds
            const addedSeconds = Math.floor((now - row.lastWorkTimestamp) / 1000);
            db.run(`UPDATE daily_stats SET workSeconds = workSeconds + ?, lastWorkTimestamp = ? WHERE userId = ? AND date = ?`, 
                [addedSeconds, now, userId, today]);
        }
    });
}

client.once('ready', () => {
    console.log(`Bot logged in as ${client.user.tag}!`);
});

client.on('interactionCreate', async interaction => {
    if (!interaction.isChatInputCommand()) return;

    const today = getToday();

    // ---------------------------------------------------------
    // COMMAND: /login
    // ---------------------------------------------------------
    if (interaction.commandName === 'login') {
        const passwordGuess = interaction.options.getString('password');
        if (passwordGuess === process.env.DAILY_PASSWORD) {
            await interaction.member.roles.add(process.env.VERIFIED_ROLE_ID);
            await interaction.reply({ content: '✅ Password correct! You have access for today.', ephemeral: true });
        } else {
            await interaction.reply({ content: '❌ Incorrect password.', ephemeral: true });
        }
    }


    // ---------------------------------------------------------
    // HANDLE BUTTON CLICKS (For the Meeting "Okay" button)
    // ---------------------------------------------------------
    if (interaction.isButton()) {
        if (interaction.customId === 'ack_meeting') {
            if (!currentMeeting) {
                return interaction.reply({ content: 'This meeting is no longer active.', ephemeral: true });
            }

            // Save the user's ID to the acknowledged list
            currentMeeting.acknowledged.add(interaction.user.id);
            return interaction.reply({ content: `✅ You have confirmed your attendance for the meeting at ${currentMeeting.time}!`, ephemeral: true });
        }
        return; 
    }

 // ---------------------------------------------------------
    // UPGRADED: /standup
    // ---------------------------------------------------------
    if (interaction.commandName === 'standup') {
        const standupEmbed = {
            color: 0x00ff99,
            title: `📋 Daily Standup: ${interaction.user.username}`,
            fields: [
                { name: '🔙 1. Completed Yesterday', value: interaction.options.getString('yesterday') },
                { name: '🔜 2. Primary Goal Today', value: interaction.options.getString('today') },
                { name: '🛑 3. Blockers', value: interaction.options.getString('blockers') },
                { name: '⏱️ 4. Task ETA', value: interaction.options.getString('eta') },
                { name: '📝 5. Notes/Updates', value: interaction.options.getString('notes') },
            ],
            timestamp: new Date().toISOString(),
        };
        await interaction.reply({ embeds: [standupEmbed] });
    }

    // ---------------------------------------------------------
    // NEW: /cancel_meeting
    // ---------------------------------------------------------
    if (interaction.commandName === 'cancel_meeting') {
        // Check if there is actually a meeting running
        if (!currentMeeting && !meetingInterval) {
            return interaction.reply({ content: 'There is no active meeting to cancel right now.', ephemeral: true });
        }

        // Stop the looping timer
        clearInterval(meetingInterval);
        
        // Reset the variables
        meetingInterval = null;
        currentMeeting = null;

        await interaction.reply('🛑 **The active meeting and all reminders have been successfully canceled.**');
    }


    

// ---------------------------------------------------------
    // UPDATED: /tasks (Check your own tasks with IDs)
    // ---------------------------------------------------------
    if (interaction.commandName === 'tasks') {
        db.all(`SELECT * FROM tasks WHERE userId = ? AND status = 'Pending'`, [interaction.user.id], (err, rows) => {
            if (rows.length === 0) return interaction.reply({ content: '🎉 You have no pending tasks!', ephemeral: true });
            
            // This now prints the unique database ID next to the task
            let taskList = rows.map(r => `**[ID: ${r.id}]** ${r.task}`).join('\n');
            interaction.reply({ content: `📌 **Your Pending Tasks:**\n${taskList}\n\n*Type \`/complete task_id\` to check one off!*`, ephemeral: true });
        });
    }

    // ---------------------------------------------------------
    // NEW: /complete
    // ---------------------------------------------------------
    if (interaction.commandName === 'complete') {
        const taskId = interaction.options.getInteger('task_id');
        const userId = interaction.user.id; // Ensure the user is completing their own task

        // First, check if the task exists and belongs to the user
        db.get(`SELECT * FROM tasks WHERE id = ? AND userId = ? AND status = 'Pending'`, [taskId, userId], (err, row) => {
            if (!row) {
                return interaction.reply({ content: '❌ Task not found or already completed. Check your `/tasks` list for the correct ID.', ephemeral: true });
            }

            // If it exists, update the status to Completed
            db.run(`UPDATE tasks SET status = 'Completed' WHERE id = ?`, [taskId], function(err) {
                interaction.reply(`✅ **Awesome job!** Task **#${taskId}** ("${row.task}") has been marked as complete and removed from your queue!`);
            });
        });
    }
    // ---------------------------------------------------------
    // NEW 2: /tasks (Check your own tasks)
    // ---------------------------------------------------------
    if (interaction.commandName === 'tasks') {
        db.all(`SELECT * FROM tasks WHERE userId = ? AND status = 'Pending'`, [interaction.user.id], (err, rows) => {
            if (rows.length === 0) return interaction.reply({ content: '🎉 You have no pending tasks!', ephemeral: true });
            
            let taskList = rows.map((r, index) => `${index + 1}. ${r.task}`).join('\n');
            interaction.reply({ content: `📌 **Your Pending Tasks:**\n${taskList}`, ephemeral: true });
        });
    }

    // ---------------------------------------------------------
    // NEW 3: /leave (Request time off)
    // ---------------------------------------------------------
    if (interaction.commandName === 'leave') {
        const reason = interaction.options.getString('reason');
        // You can log this to the database, but for now, it alerts the channel
        await interaction.reply(`🌴 **Leave Request:** ${interaction.user.username} has requested leave today. Reason: *${reason}*`);
    }

    // ---------------------------------------------------------
    // NEW 4: /pomodoro (25 Min Focus Timer)
    // ---------------------------------------------------------
    if (interaction.commandName === 'pomodoro') {
        await interaction.reply(`🍅 **Pomodoro Started!** Focus for 25 minutes, ${interaction.user.username}. I will ping you when it's done.`);
        
        setTimeout(() => {
            interaction.channel.send(`⏰ <@${interaction.user.id}> Your 25-minute Pomodoro is up! Take a 5-minute break.`);
        }, 25 * 60 * 1000); // 25 minutes in milliseconds
    }

    // ---------------------------------------------------------
    // NEW: /meeting (With 15-minute reminders)
    // ---------------------------------------------------------
    if (interaction.commandName === 'meeting') {
        const time = interaction.options.getString('time');
        const topic = interaction.options.getString('topic');

        // If there is already a meeting running, cancel its timer first
        if (meetingInterval) clearInterval(meetingInterval);
        
        // Setup the new meeting
        currentMeeting = {
            time: time,
            topic: topic,
            acknowledged: new Set() // This will hold the IDs of people who clicked "Okay"
        };

        // Create the Green "Okay" Button
        const confirmButton = new ButtonBuilder()
            .setCustomId('ack_meeting')
            .setLabel('✅ Okay, I will be there!')
            .setStyle(ButtonStyle.Success);

        const row = new ActionRowBuilder().addComponents(confirmButton);

        // Announce the meeting
        await interaction.reply({ 
            content: `📢 **TEAM MEETING ALERT** <@&${process.env.VERIFIED_ROLE_ID}>\n\n**Topic:** ${topic}\n**Time:** ${time}\n\n👇 **Please click the button below to confirm you have seen this!** Reminders will ping every 15 minutes until you do.`,
            components: [row]
        });

        const channel = interaction.channel;

        // Start the 15-minute reminder loop
        meetingInterval = setInterval(async () => {
            if (!currentMeeting) return clearInterval(meetingInterval);

            // Get everyone who has the Verified role
            const guild = interaction.guild;
            const verifiedRole = guild.roles.cache.get(process.env.VERIFIED_ROLE_ID);
            if (!verifiedRole) return;

            let missingUsers = [];
            
            // Check who hasn't clicked the button yet
            verifiedRole.members.forEach(member => {
                if (!member.user.bot && !currentMeeting.acknowledged.has(member.id)) {
                    missingUsers.push(`<@${member.id}>`);
                }
            });

            // If everyone clicked it, stop the timer!
            if (missingUsers.length === 0) {
                channel.send(`🎉 Everyone has acknowledged the meeting for **${time}**! Reminders stopped.`);
                clearInterval(meetingInterval);
                currentMeeting = null;
            } else {
                // Otherwise, ping only the missing people
                channel.send(`⏰ **Meeting Reminder!** ${missingUsers.join(' ')}\nPlease scroll up and click the "Okay" button for the meeting at **${time}**!`);
            }
            
        }, 15 * 60 * 1000); // 15 minutes (in milliseconds)
    }

    // ---------------------------------------------------------
    // NEW 5: /links (Quick Access)
    // ---------------------------------------------------------
    if (interaction.commandName === 'links') {
        const linksEmbed = {
            color: 0x5865F2,
            title: '🔗 Important Project Links',
            description: `
            **Main Website:** [TechWisdom](https://yourwebsite.com)
            **Designs:** [Figma Workspace](https://figma.com)
            **Codebase:** [GitHub Repo](https://github.com)
            **ERP System:** [Login Portal](https://your-erp-link.com)
            `,
        };
        await interaction.reply({ embeds: [linksEmbed], ephemeral: true });
    }
    // ---------------------------------------------------------
    // COMMAND: /check_hours @user (Admin Only)
    // ---------------------------------------------------------
    if (interaction.commandName === 'check_hours') {
        // Optional: Check if the person running the command has an Admin role here
        const targetUser = interaction.options.getUser('employee');
        
        db.get(`SELECT * FROM daily_stats WHERE userId = ? AND date = ?`, [targetUser.id, today], (err, row) => {
            if (!row) {
                return interaction.reply({ content: `${targetUser.username} has not logged any activity today.`, ephemeral: true });
            }
let activeSeconds = row.presenceSeconds;
            let voiceSeconds = row.voiceSeconds;
            const now = Date.now();

            // Add the "live" running time if they are currently online
            if (row.lastPresenceTimestamp) {
                activeSeconds += Math.floor((now - row.lastPresenceTimestamp) / 1000);
            }
            
            // Add the "live" running time if they are currently in a voice channel
            if (row.lastVoiceTimestamp) {
                voiceSeconds += Math.floor((now - row.lastVoiceTimestamp) / 1000);
            }

            const activeHours = (activeSeconds / 3600).toFixed(4); // Using 4 decimals for testing so you can see small changes
            const voiceHours = (voiceSeconds / 3600).toFixed(4);
            interaction.reply({ 
                content: `📊 **Hours for ${targetUser.username} today:**\n🟢 Online/Active: ${activeHours} hours\n🎙️ Voice Activity: ${voiceHours} hours`, 
                ephemeral: true 
            });
        });
    }

    // ---------------------------------------------------------
    // COMMAND: /attendance_report (Admin Only)
    // ---------------------------------------------------------
    if (interaction.commandName === 'attendance_report') {
        await interaction.deferReply(); // The PDF takes a second to generate, so we tell Discord to wait

        db.all(`SELECT * FROM daily_stats WHERE date = ?`, [today], async (err, rows) => {
            if (rows.length === 0) {
                return interaction.editReply('No attendance data found for today.');
            }

            const doc = new PDFDocument();
            const filePath = `./Attendance_${today}.pdf`;
            doc.pipe(fs.createWriteStream(filePath));

            // PDF Styling and Header
            doc.fontSize(20).text('TechWisdom Daily Attendance Report', { align: 'center' });
            doc.moveDown();
            doc.fontSize(14).text(`Date: ${today}`, { align: 'center' });
            doc.moveDown();
            doc.fontSize(12).text('---------------------------------------------------');
            doc.moveDown();

            // Loop through the database rows and add employees to the PDF
            for (const row of rows) {
                try {
                    // Fetch the Discord user object to get their readable username
                    const user = await client.users.fetch(row.userId);
                    const activeHours = (row.presenceSeconds / 3600).toFixed(2);
                    const voiceHours = (row.voiceSeconds / 3600).toFixed(2);
                    
                    // Simple logic to check if they met the 2hr / 1hr rule
                    const status = (activeHours >= 2 && voiceHours >= 1) ? '✅ PASS' : '❌ FAIL';

                    doc.text(`Employee: ${user.username}`);
                    doc.text(`Online Time: ${activeHours} hrs | Voice Time: ${voiceHours} hrs`);
                    doc.text(`Daily Requirement Status: ${status}`);
                    doc.moveDown();
                } catch (error) {
                    console.error("Could not fetch user info for PDF", error);
                }
            }

            // Finalize the PDF file
            doc.end();

            // Wait a brief moment for the file system to finish saving the PDF
            setTimeout(async () => {
                const attachment = new AttachmentBuilder(filePath);
                await interaction.editReply({ 
                    content: `Here is the official attendance sheet for ${today}:`, 
                    files: [attachment] 
                });
            }, 1000); 
        });
    }
});

// 4. Track "Active" Time (Presence/Online status)
client.on('presenceUpdate', (oldPresence, newPresence) => {
    if (!newPresence || !newPresence.userId) return;
    const userId = newPresence.userId;
    const today = getToday();
    const now = Date.now();

    const isOnline = newPresence.status !== 'offline';
    const wasOnline = oldPresence && oldPresence.status !== 'offline';

    db.get(`SELECT * FROM daily_stats WHERE userId = ? AND date = ?`, [userId, today], (err, row) => {
        if (!row) {
            // Initialize user for today
            db.run(`INSERT INTO daily_stats (userId, date, lastPresenceTimestamp) VALUES (?, ?, ?)`, 
                [userId, today, isOnline ? now : null]);
        } else {
            if (wasOnline && !isOnline && row.lastPresenceTimestamp) {
                // User went offline, add session time to total
                const sessionSeconds = Math.floor((now - row.lastPresenceTimestamp) / 1000);
                db.run(`UPDATE daily_stats SET presenceSeconds = presenceSeconds + ?, lastPresenceTimestamp = NULL WHERE userId = ? AND date = ?`, 
                    [sessionSeconds, userId, today]);
            } else if (!wasOnline && isOnline) {
                // User came online, start timer
                db.run(`UPDATE daily_stats SET lastPresenceTimestamp = ? WHERE userId = ? AND date = ?`, 
                    [now, userId, today]);
            }
        }
    });
});

// 5. Track "Activity" Time (Voice Channels)
client.on('voiceStateUpdate', (oldState, newState) => {
    if (newState.member.user.bot) return;
    const userId = newState.id;
    const today = getToday();
    const now = Date.now();

    const joined = !oldState.channelId && newState.channelId;
    const left = oldState.channelId && !newState.channelId;

    db.get(`SELECT * FROM daily_stats WHERE userId = ? AND date = ?`, [userId, today], (err, row) => {
        if (!row && joined) {
            db.run(`INSERT INTO daily_stats (userId, date, lastVoiceTimestamp) VALUES (?, ?, ?)`, 
                [userId, today, now]);
        } else if (row) {
            if (joined) {
                db.run(`UPDATE daily_stats SET lastVoiceTimestamp = ? WHERE userId = ? AND date = ?`, 
                    [now, userId, today]);
            } else if (left && row.lastVoiceTimestamp) {
                const sessionSeconds = Math.floor((now - row.lastVoiceTimestamp) / 1000);
                db.run(`UPDATE daily_stats SET voiceSeconds = voiceSeconds + ?, lastVoiceTimestamp = NULL WHERE userId = ? AND date = ?`, 
                    [sessionSeconds, userId, today]);
            }
        }
    });
});

// 6. Midnight Reset: Remove Roles & Check Targets
cron.schedule('0 0 * * *', async () => {
    console.log("Running midnight reset...");
    const guild = client.guilds.cache.get(process.env.GUILD_ID);
    const verifiedRole = guild.roles.cache.get(process.env.VERIFIED_ROLE_ID);
    const yesterday = getToday(); 

    // Check who hit the 2hr active / 1hr activity marks
    db.all(`SELECT * FROM daily_stats WHERE date = ?`, [yesterday], (err, rows) => {
        rows.forEach(row => {
            const presenceHours = row.presenceSeconds / 3600;
            const voiceHours = row.voiceSeconds / 3600;
            if (presenceHours < 2 || voiceHours < 1) {
                console.log(`User ${row.userId} failed. Active: ${presenceHours.toFixed(2)}h, Voice: ${voiceHours.toFixed(2)}h`);
            }
        });
    });

    // Remove role from everyone
    verifiedRole.members.forEach(async member => {
        try {
            await member.roles.remove(verifiedRole);
        } catch (e) {
            console.error(`Failed to remove role from ${member.user.tag}`);
        }
    });
});



// ---------------------------------------------------------
// LIVE WEB DASHBOARD SERVER
// ---------------------------------------------------------
// UPDATED LIVE WEB DASHBOARD SERVER (Integrated Features)
// ---------------------------------------------------------
app.get('/', (req, res) => {
    const today = getToday();
    
    // 1. Fetch all activity stats for today
    db.all(`SELECT * FROM daily_stats WHERE date = ?`, [today], async (err, statsRows) => {
        if (err) {
            console.error(err);
            return res.status(500).send("Database Error");
        }

        // 2. Fetch all pending tasks grouped by user
        db.all(`SELECT userId, COUNT(*) as count FROM tasks WHERE status = 'Pending' GROUP BY userId`, [], async (err, taskRows) => {
            
            // Create a lookup dictionary for task counts
            const taskCounts = {};
            if (taskRows) {
                taskRows.forEach(r => taskCounts[r.userId] = r.count);
            }

            let employeeData = [];
            
            // 3. Process each employee's data
            for (const row of statsRows) {
                try {
                    // Fetch Discord user object for their name
                    const user = await client.users.fetch(row.userId);
                    
                    const now = Date.now();
                    
                    // VOICE CALCULATION
                    let voiceSeconds = row.voiceSeconds || 0;
                    if (row.lastVoiceTimestamp) {
                        voiceSeconds += Math.floor((now - row.lastVoiceTimestamp) / 1000);
                    }

                    // ACTIVE WORK CALCULATION (Typing/Messaging)
                    let workSeconds = row.workSeconds || 0;
                    // If they are currently in a "Work Session" (active in last 10 mins)
                    if (row.lastWorkTimestamp && (now - row.lastWorkTimestamp) < 10 * 60 * 1000) {
                        workSeconds += Math.floor((now - row.lastWorkTimestamp) / 1000);
                    }

                    // ONLINE CALCULATION (Presence)
                    let activeSeconds = row.presenceSeconds || 0;
                    if (row.lastPresenceTimestamp) {
                        activeSeconds += Math.floor((now - row.lastPresenceTimestamp) / 1000);
                    }

                    // MEETING STATUS CALCULATION
                    let mStatus = "None";
                    if (currentMeeting) {
                        mStatus = currentMeeting.acknowledged.has(row.userId) ? "Confirmed" : "Waiting";
                    }

                    // Push formatted data to the array
                    employeeData.push({
                        name: user.username,
                        activeHours: (activeSeconds / 3600).toFixed(2), // Total Online
                        workHours: (workSeconds / 3600).toFixed(2),     // Real Typing/Chat Activity
                        voiceHours: (voiceSeconds / 3600).toFixed(2),    // Audio/Call Time
                        pendingTasks: taskCounts[row.userId] || 0,
                        meetingStatus: mStatus
                    });
                } catch (error) {
                    console.error(`Could not fetch data for user ${row.userId}:`, error);
                }
            }
            
            // 4. Render the amber-500 Tailwind Dashboard
            res.render('index', { 
                data: employeeData, 
                date: today 
            });
        });
    });
});
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`🌐 Dashboard is live on port ${PORT}`));

client.login(process.env.BOT_TOKEN);